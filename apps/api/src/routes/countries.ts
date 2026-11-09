import { type Db, schema } from "@surge/db";
import {
  audiencePlatform,
  COUNTRY_ANALYSES_PER_DAY,
  COUNTRY_ANALYSIS_FRESH_MS,
  type CountryAnalysisRequestStatus,
  type CountryAudience,
  type CountryLocalTime,
  type CountryViewResponse,
  countryCode,
  countryName,
  interestChange,
  keywordCacheKey,
  keywordJobId,
  NEWS_SHOWN_MS,
  X_SOURCE,
} from "@surge/shared";
import { countryFacts } from "@surge/shared/country-facts";
import { countryLanguages } from "@surge/shared/country-languages";
import { normalizeTerm } from "@surge/sources";
import { and, asc, count, desc, eq, gt, gte, lte } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.ts";
import type { ForecastJobState, RequestForecast } from "./requests.ts";
import { cachedInterest, type TrendsDeps } from "./trends.ts";

/** A country's IANA time zones (V8's Intl.Locale; not yet in TypeScript's lib). */
function zonesOf(code: string): string[] {
  const locale = new Intl.Locale(`und-${code}`) as Intl.Locale & {
    getTimeZones?: () => string[] | undefined;
  };
  return locale.getTimeZones?.() ?? [];
}

type Local = { zone: string; offset: number; weekday: string; hour: number; time: string };

function inZone(at: Date, zone: string): Local {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  const wall = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
  );
  return {
    zone,
    offset: Math.round((wall - at.getTime()) / 60_000),
    weekday: String(parts.weekday),
    hour: Number(parts.hour),
    time: `${parts.hour}:${parts.minute}`,
  };
}

/**
 * When `at` falls in the country: "Tue 14:00", or the span across its time
 * zones ("Tue 09:00–12:00"). Waking: every zone is between 07:00 and 22:59.
 */
export function countryLocalTime(at: Date, code: string): CountryLocalTime | null {
  const zones = zonesOf(code);
  if (!zones.length) return null;
  const locals = zones.map((z) => inZone(at, z)).sort((a, b) => a.offset - b.offset);
  const first = locals[0] as Local;
  const last = locals.at(-1) as Local;
  const label =
    first.offset === last.offset
      ? `${first.weekday} ${first.time}`
      : first.weekday === last.weekday
        ? `${first.weekday} ${first.time}–${last.time}`
        : `${first.weekday} ${first.time}–${last.weekday} ${last.time}`;
  return {
    label,
    zones: new Set(locals.map((l) => l.offset)).size,
    waking: locals.every((l) => l.hour >= 7 && l.hour <= 22),
  };
}

/** The post's calendar date(s) in the country: one per distinct date across its time zones. */
export function localDates(at: Date, code: string): string[] {
  const zones = zonesOf(code);
  return [
    ...new Set(
      (zones.length ? zones : ["UTC"]).map((zone) =>
        new Intl.DateTimeFormat("en-CA", { timeZone: zone, dateStyle: "short" }).format(at),
      ),
    ),
  ];
}

const DAY = 86_400_000;
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/**
 * Holidays, languages and news for a country: holidays within 3 days of the
 * post (or the next 14 days when it has no time yet), and the latest
 * political and crisis headlines from the last 48 hours.
 */
async function countryContextFor(db: Db, code: string, at: Date | null, now: Date) {
  const days = at ? localDates(at, code) : [];
  const from = at ? isoDay(at.getTime() - 3 * DAY) : isoDay(now.getTime());
  const to = at ? isoDay(at.getTime() + 3 * DAY) : isoDay(now.getTime() + 14 * DAY);
  const h = schema.publicHolidays;
  const holidays = (
    await db
      .select()
      .from(h)
      .where(and(eq(h.country, code), gte(h.date, from), lte(h.date, to)))
      .orderBy(asc(h.date))
  ).map((r) => ({
    date: r.date,
    name: r.name,
    localName: r.localName,
    national: r.national,
    onPostDay: days.includes(r.date),
  }));
  const n = schema.newsEvents;
  const news = (
    await db
      .select()
      .from(n)
      .where(and(eq(n.country, code), gt(n.seenAt, new Date(now.getTime() - NEWS_SHOWN_MS))))
      .orderBy(desc(n.seenAt))
      .limit(8)
  ).map((r) => ({
    title: r.title,
    url: r.url,
    domain: r.domain,
    category: r.category === "crisis" ? ("crisis" as const) : ("politics" as const),
    seenAt: r.seenAt.toISOString(),
  }));
  return { holidays, languages: countryLanguages(code), news };
}

const jobResult = z
  .object({ status: z.string(), analysisId: z.string().optional(), reason: z.string().optional() })
  .partial();

const SKIP_MESSAGES: Record<string, string> = {
  missing: "This post is no longer in Buffer.",
  "no-forecast": "This post doesn't have a forecast yet. Try again once it does.",
};

export function countryStatus(
  job: Awaited<ReturnType<ForecastJobState>>,
): CountryAnalysisRequestStatus {
  if (!job) return { state: "unknown", analysisId: null, message: null };
  if (job.state === "completed") {
    const r = jobResult.safeParse(job.result);
    const result = r.success ? r.data : {};
    if (result.status === "country") {
      return { state: "done", analysisId: result.analysisId ?? null, message: null };
    }
    return {
      state: "skipped",
      analysisId: null,
      message: SKIP_MESSAGES[result.reason ?? ""] ?? "The analysis was skipped.",
    };
  }
  if (job.state === "failed") {
    return {
      state: "failed",
      analysisId: null,
      message: "Couldn't analyse this country. Try again in a moment.",
    };
  }
  if (job.state === "active") return { state: "running", analysisId: null, message: null };
  return { state: "queued", analysisId: null, message: null };
}

/**
 * A post in one country: its trend fit, when it lands there, public facts
 * about the country (World Bank), and an analysis the ML worker writes on
 * request (live trends from Google and X, and a note on how it could land).
 */
/** The user's own audience in a country, per connected platform with a breakdown. */
async function audienceIn(db: Db, userId: string, code: string): Promise<CountryAudience[]> {
  const rows = await db
    .select({
      platform: schema.audienceConnections.platform,
      accountName: schema.audienceConnections.accountName,
      basis: schema.audienceSnapshots.basis,
      countries: schema.audienceSnapshots.countries,
      ages: schema.audienceSnapshots.ages,
      genders: schema.audienceSnapshots.genders,
      fetchedAt: schema.audienceSnapshots.fetchedAt,
    })
    .from(schema.audienceSnapshots)
    .innerJoin(
      schema.audienceConnections,
      eq(schema.audienceConnections.id, schema.audienceSnapshots.connectionId),
    )
    .where(eq(schema.audienceSnapshots.userId, userId));
  return rows.flatMap((r) => {
    const platform = audiencePlatform.safeParse(r.platform);
    if (!platform.success || !r.countries.length) return [];
    const i = r.countries.findIndex((c) => c.key === code);
    return [
      {
        platform: platform.data,
        accountName: r.accountName,
        basis: r.basis === "views" ? ("views" as const) : ("followers" as const),
        share: i >= 0 ? (r.countries[i]?.share ?? 0) : 0,
        rank: i >= 0 ? i + 1 : null,
        topAge: r.ages[0] ?? null,
        genders: r.genders,
        syncedAt: r.fetchedAt.toISOString(),
      },
    ];
  });
}

/**
 * Search interest in `term` in a country: the cached series (written by the
 * worker's trends-keyword job), or a queued fetch and "pending".
 */
async function searchInterestFor(
  trends: TrendsDeps | null,
  term: string | undefined,
  code: string,
  now: Date,
): Promise<CountryViewResponse["searchInterest"]> {
  if (!trends || !term) return null;
  const normalized = normalizeTerm(term);
  const hit = await trends.getCached(keywordCacheKey(code, normalized));
  const cached = hit ? cachedInterest.safeParse(JSON.parse(hit)) : null;
  if (cached?.success) {
    const { vendor, sample, points } = cached.data;
    return { status: "ready", term, vendor, sample, change: interestChange(points), points };
  }
  await trends.enqueueKeyword({ term, country: code }, keywordJobId(code, normalized, now));
  return { status: "pending", term };
}

export function countryRoutes(
  db: Db,
  requestForecast: RequestForecast,
  jobState: ForecastJobState = async () => null,
  now = () => new Date(),
  trends: TrendsDeps | null = null,
) {
  const app = new Hono<AppEnv>();

  const params = (c: { req: { param: (k: string) => string } }) => {
    const id = z.uuid().safeParse(c.req.param("id"));
    const code = countryCode.safeParse(c.req.param("code").toUpperCase());
    return id.success && code.success ? { id: id.data, code: code.data } : null;
  };

  const ownPost = async (id: string, userId: string) => {
    const [post] = await db
      .select({
        id: schema.posts.id,
        contentHash: schema.posts.contentHash,
        dueAt: schema.posts.dueAt,
        sentAt: schema.posts.sentAt,
        deletedAt: schema.posts.deletedAt,
      })
      .from(schema.posts)
      .where(and(eq(schema.posts.id, id), eq(schema.posts.userId, userId)));
    return post ?? null;
  };

  const latestForecast = async (postId: string) => {
    const [f] = await db
      .select({
        id: schema.forecasts.id,
        countryScores: schema.forecasts.countryScores,
        topics: schema.forecasts.topics,
      })
      .from(schema.forecasts)
      .where(and(eq(schema.forecasts.postId, postId), eq(schema.forecasts.requestedBy, "system")))
      .orderBy(desc(schema.forecasts.createdAt))
      .limit(1);
    return f ?? null;
  };

  app.get("/posts/:id/countries/:code", async (c) => {
    const p = params(c);
    if (!p) return c.json({ error: "not found" }, 404);
    const post = await ownPost(p.id, c.var.user.id);
    if (!post) return c.json({ error: "not found" }, 404);
    const forecast = await latestForecast(post.id);
    const score = forecast?.countryScores.find((s) => s.country === p.code);
    const at = post.sentAt ?? post.dueAt;
    const [row] = await db
      .select()
      .from(schema.countryAnalyses)
      .where(
        and(eq(schema.countryAnalyses.postId, post.id), eq(schema.countryAnalyses.country, p.code)),
      )
      .orderBy(desc(schema.countryAnalyses.createdAt))
      .limit(1);
    const [x] = await db
      .select({ n: count() })
      .from(schema.trends)
      .where(
        and(
          eq(schema.trends.source, X_SOURCE),
          eq(schema.trends.country, p.code),
          gt(schema.trends.expiresAt, now()),
        ),
      );
    const body: CountryViewResponse = {
      country: p.code,
      name: countryName(p.code),
      fit: score?.fit ?? null,
      term: score?.term ?? null,
      localTime: at ? countryLocalTime(at, p.code) : null,
      facts: countryFacts(p.code),
      ...(await countryContextFor(db, p.code, at, now())),
      audience: await audienceIn(db, c.var.user.id, p.code),
      searchInterest: await searchInterestFor(trends, forecast?.topics[0], p.code, now()),
      xTrends: (x?.n ?? 0) > 0,
      analysis: row
        ? {
            id: row.id,
            createdAt: row.createdAt.toISOString(),
            summary: row.summary,
            factors: row.factors,
            trends: row.trends,
            llmMode: row.llmMode === "live" ? "live" : "offline",
            stale:
              row.contentHash !== post.contentHash ||
              now().getTime() - row.createdAt.getTime() > COUNTRY_ANALYSIS_FRESH_MS,
          }
        : null,
    };
    return c.json(body);
  });

  app.post("/posts/:id/countries/:code", async (c) => {
    const p = params(c);
    if (!p) return c.json({ error: "not found" }, 404);
    const post = await ownPost(p.id, c.var.user.id);
    if (!post || post.deletedAt) return c.json({ error: "not found" }, 404);
    const forecast = await latestForecast(post.id);
    if (!forecast) {
      return c.json({ error: "This post doesn't have a forecast yet." }, 409);
    }
    // Live mode calls Haiku: cap analyses per user per day.
    const [made] = await db
      .select({ n: count() })
      .from(schema.countryAnalyses)
      .where(
        and(
          eq(schema.countryAnalyses.userId, c.var.user.id),
          gt(schema.countryAnalyses.createdAt, new Date(now().getTime() - 86_400_000)),
        ),
      );
    if ((made?.n ?? 0) >= COUNTRY_ANALYSES_PER_DAY) {
      return c.json(
        { error: `You've asked for ${COUNTRY_ANALYSES_PER_DAY} country analyses today.` },
        429,
      );
    }
    const at = post.sentAt ?? post.dueAt;
    const local = at ? countryLocalTime(at, p.code) : null;
    const context = await countryContextFor(db, p.code, at, now());
    const interest = await searchInterestFor(trends, forecast?.topics[0], p.code, now());
    const minute = Math.floor(now().getTime() / 60_000);
    const jobId = `country-${post.id}-${p.code}-m${minute}`;
    await requestForecast(
      {
        postId: post.id,
        reason: "country",
        country: p.code,
        context: {
          name: countryName(p.code),
          facts: countryFacts(p.code),
          localTime: local?.label ?? null,
          waking: local?.waking ?? null,
          holidays: context.holidays,
          languages: context.languages,
          news: context.news.map(({ title, category, domain }) => ({ title, category, domain })),
          audience: await audienceIn(db, c.var.user.id, p.code),
          // Sample data never reaches the note.
          searchInterest:
            interest?.status === "ready" && !interest.sample
              ? { term: interest.term, change: interest.change, vendor: interest.vendor }
              : null,
        },
      },
      jobId,
    );
    return c.json({ status: "queued", jobId }, 202);
  });

  app.get("/posts/:id/countries/:code/requests/:jobId", async (c) => {
    const p = params(c);
    const jobId = c.req.param("jobId");
    if (!p || !jobId.startsWith(`country-${p.id}-${p.code}-`)) {
      return c.json({ error: "not found" }, 404);
    }
    const post = await ownPost(p.id, c.var.user.id);
    if (!post) return c.json({ error: "not found" }, 404);
    return c.json(countryStatus(await jobState(jobId)));
  });

  return app;
}
