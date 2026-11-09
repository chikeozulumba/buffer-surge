import { type Db, schema } from "@surge/db";
import {
  COMPARE_MAX_TRENDS,
  type CountryCode,
  countryCode,
  type KeywordInterestResponse,
  keywordCacheKey,
  keywordJobId,
  TREND_TTL_MS,
  TRENDS_POLL_EVERY_MS,
  type TrendSummary,
  type TrendsKeywordPayload,
  type TrendsResponse,
} from "@surge/shared";
import { normalizeTerm } from "@surge/sources";
import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.ts";

/** What the trends routes need from Redis and the trends-keyword queue. */
export type TrendsDeps = {
  getCached: (key: string) => Promise<string | null>;
  enqueueKeyword: (payload: TrendsKeywordPayload, jobId: string) => Promise<void>;
  now?: () => Date;
};

// No country: the user's first target country.
const trendsQuery = z.object({ country: countryCode.optional() });
const keywordQuery = z.object({
  term: z.string().trim().min(1).max(100),
  country: countryCode.optional(),
});

export const cachedInterest = z.object({
  term: z.string(),
  country: countryCode,
  vendor: z.string(),
  sample: z.boolean(),
  fetchedAt: z.string(),
  points: z.array(z.object({ ts: z.string(), value: z.number() })),
});

const MAX_PER_SOURCE = 50;

function summary(r: typeof schema.trends.$inferSelect): TrendSummary {
  return {
    id: r.id,
    source: r.source,
    country: r.country as CountryCode,
    term: r.term,
    approxTraffic: r.approxTraffic,
    startedAt: r.startedAt.toISOString(),
    lastSeenAt: r.lastSeenAt.toISOString(),
    expiresAt: r.expiresAt.toISOString(),
    picture: r.picture,
    pictureSource: r.pictureSource,
    news: r.news,
  };
}

const lookupQuery = z.object({
  ids: z
    .string()
    .transform((s) => s.split(",").filter(Boolean))
    .pipe(z.array(z.uuid()).min(1).max(COMPARE_MAX_TRENDS)),
});

export function trendsRoutes(db: Db, deps: TrendsDeps) {
  const app = new Hono<AppEnv>();
  const now = deps.now ?? (() => new Date());

  async function firstTarget(userId: string): Promise<CountryCode | null> {
    const [row] = await db
      .select({ countries: schema.userPreferences.targetCountries })
      .from(schema.userPreferences)
      .where(eq(schema.userPreferences.userId, userId));
    return countryCode.safeParse(row?.countries[0]).data ?? null;
  }

  app.get("/trends", async (c) => {
    const parsed = trendsQuery.safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: "invalid country" }, 400);
    const country = parsed.data.country ?? (await firstTarget(c.var.user.id));
    if (!country) return c.json({ error: "pick target countries first" }, 400);
    const at = now();

    const [all, [poll]] = await Promise.all([
      db
        .select()
        .from(schema.trends)
        .where(and(eq(schema.trends.country, country), gt(schema.trends.expiresAt, at)))
        .orderBy(sql`${schema.trends.approxTraffic} desc nulls last`, desc(schema.trends.startedAt))
        .limit(200),
      db.select().from(schema.trendPollState).where(eq(schema.trendPollState.country, country)),
    ]);

    // Up to 50 per source, so one busy source doesn't crowd out the others.
    const perSource = new Map<string, number>();
    const rows = all.filter((r) => {
      const n = (perSource.get(r.source) ?? 0) + 1;
      perSource.set(r.source, n);
      return n <= MAX_PER_SOURCE;
    });

    const refreshedAt = poll?.lastSucceededAt ?? null;
    const failedSince = !!poll?.lastPolledAt && (!refreshedAt || poll.lastPolledAt > refreshedAt);
    const old = !!refreshedAt && at.getTime() - refreshedAt.getTime() > TREND_TTL_MS;
    const nextFrom = poll?.lastPolledAt ?? refreshedAt;

    const body: TrendsResponse = {
      country,
      refreshedAt: refreshedAt?.toISOString() ?? null,
      nextRefreshAt: nextFrom
        ? new Date(nextFrom.getTime() + TRENDS_POLL_EVERY_MS).toISOString()
        : null,
      stale: failedSince || old,
      trends: rows.map(summary),
    };
    return c.json(body);
  });

  // Trends by id, live or expired: the ones picked for Compare, from any country.
  app.get("/trends/lookup", async (c) => {
    const parsed = lookupQuery.safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: "invalid ids" }, 400);
    const rows = await db
      .select()
      .from(schema.trends)
      .where(inArray(schema.trends.id, parsed.data.ids));
    const byId = new Map(rows.map((r) => [r.id, summary(r)]));
    const trends = parsed.data.ids.flatMap((id) => byId.get(id) ?? []);
    return c.json({ trends });
  });

  // Keyword interest: from the 1-hour cache, else queue a fetch and ask the client to poll.
  app.get("/trends/keyword", async (c) => {
    const parsed = keywordQuery.safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: "invalid query" }, 400);
    const { term } = parsed.data;
    const country = parsed.data.country ?? (await firstTarget(c.var.user.id));
    if (!country) return c.json({ error: "pick target countries first" }, 400);
    const key = keywordCacheKey(country, normalizeTerm(term));

    const hit = await deps.getCached(key);
    const cached = hit ? cachedInterest.safeParse(JSON.parse(hit)) : null;
    if (cached?.success) {
      const body: KeywordInterestResponse = { status: "ready", ...cached.data };
      return c.json(body);
    }
    await deps.enqueueKeyword({ term, country }, keywordJobId(country, normalizeTerm(term), now()));
    const body: KeywordInterestResponse = { status: "pending" };
    return c.json(body, 202);
  });

  return app;
}
