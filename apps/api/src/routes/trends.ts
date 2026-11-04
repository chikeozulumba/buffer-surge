import { type Db, schema } from "@surge/db";
import {
  type CountryCode,
  countryCode,
  type KeywordInterestResponse,
  keywordCacheKey,
  TREND_TTL_MS,
  TRENDS_POLL_EVERY_MS,
  type TrendsKeywordPayload,
  type TrendsResponse,
} from "@surge/shared";
import { normalizeTerm } from "@surge/sources";
import { and, desc, eq, gt, sql } from "drizzle-orm";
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

const cachedInterest = z.object({
  term: z.string(),
  country: countryCode,
  vendor: z.string(),
  sample: z.boolean(),
  fetchedAt: z.string(),
  points: z.array(z.object({ ts: z.string(), value: z.number() })),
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

    const [rows, [poll]] = await Promise.all([
      db
        .select()
        .from(schema.trends)
        .where(and(eq(schema.trends.country, country), gt(schema.trends.expiresAt, at)))
        .orderBy(sql`${schema.trends.approxTraffic} desc nulls last`, desc(schema.trends.startedAt))
        .limit(50),
      db.select().from(schema.trendPollState).where(eq(schema.trendPollState.country, country)),
    ]);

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
      trends: rows.map((r) => ({
        id: r.id,
        term: r.term,
        approxTraffic: r.approxTraffic,
        startedAt: r.startedAt.toISOString(),
        lastSeenAt: r.lastSeenAt.toISOString(),
        expiresAt: r.expiresAt.toISOString(),
        picture: r.picture,
        pictureSource: r.pictureSource,
        news: r.news,
      })),
    };
    return c.json(body);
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
    // One job per term, country and hour, however many viewers ask.
    const hour = Math.floor(now().getTime() / 3_600_000);
    const id = `kw-${country}-${Buffer.from(normalizeTerm(term)).toString("base64url")}-h${hour}`;
    await deps.enqueueKeyword({ term, country }, id);
    const body: KeywordInterestResponse = { status: "pending" };
    return c.json(body, 202);
  });

  return app;
}
