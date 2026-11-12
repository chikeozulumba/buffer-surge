import { type Db, schema } from "@surge/db";
import { KEYWORD_CACHE_TTL_S, keywordCacheKey, TREND_TTL_MS } from "@surge/shared";
import {
  fetchTrendingNow,
  type KeywordInterest,
  normalizeTerm,
  type TrendVendor,
} from "@surge/sources";
import { sql } from "drizzle-orm";
import type { Redis } from "ioredis";

export const RSS_SOURCE = "google_rss";

const hourOf = (d: Date) => {
  const h = new Date(d);
  h.setUTCMinutes(0, 0, 0);
  return h;
};

/**
 * Poll one country's Trending Now RSS feed: upsert each trend (extending its
 * expiry), record its traffic in trend_series, and note the poll's health.
 * Trends that drop out of the feed are left alone and expire on their own.
 */
export async function pollTrendingNow(
  { db, fetch: f, now = () => new Date() }: { db: Db; fetch?: typeof fetch; now?: () => Date },
  country: string,
) {
  const polledAt = now();
  const poll = (set: Partial<typeof schema.trendPollState.$inferInsert>) =>
    db
      .insert(schema.trendPollState)
      .values({ country, lastPolledAt: polledAt, ...set })
      .onConflictDoUpdate({
        target: schema.trendPollState.country,
        set: { lastPolledAt: polledAt, ...set },
      });

  let items: Awaited<ReturnType<typeof fetchTrendingNow>>;
  try {
    items = await fetchTrendingNow(country, {
      ...(f ? { fetch: f } : {}),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    await poll({ lastError: err instanceof Error ? err.message.slice(0, 500) : String(err) });
    throw err;
  }

  const expiresAt = new Date(polledAt.getTime() + TREND_TTL_MS);
  const t = schema.trends;
  // A term seen again after it expired is a new run of the trend: restart its clocks.
  const expired = sql`${t.expiresAt} < ${polledAt.toISOString()}::timestamptz`;

  // Dedupe terms that normalize to the same key (the upsert can't touch a row twice).
  const byTerm = new Map(items.map((i) => [normalizeTerm(i.title), i]));
  await db.transaction(async (tx) => {
    for (const [normalizedTerm, item] of byTerm) {
      const news = item.news.slice(0, 5).map(({ title, url, source }) => ({ title, url, source }));
      await tx
        .insert(t)
        .values({
          source: RSS_SOURCE,
          country,
          term: item.title,
          normalizedTerm,
          approxTraffic: item.approxTraffic,
          startedAt: item.startedAt,
          firstSeenAt: polledAt,
          lastSeenAt: polledAt,
          expiresAt,
          picture: item.picture,
          pictureSource: item.pictureSource,
          news,
        })
        .onConflictDoUpdate({
          target: [t.source, t.country, t.normalizedTerm],
          set: {
            term: item.title,
            approxTraffic: item.approxTraffic,
            startedAt: sql`case when ${expired} then excluded.started_at else least(${t.startedAt}, excluded.started_at) end`,
            firstSeenAt: sql`case when ${expired} then excluded.first_seen_at else ${t.firstSeenAt} end`,
            lastSeenAt: polledAt,
            expiresAt,
            picture: item.picture,
            pictureSource: item.pictureSource,
            news,
          },
        });
    }

    const points = [...byTerm]
      .filter(([, i]) => i.approxTraffic !== null)
      .map(([normalizedTerm, i]) => ({
        ts: hourOf(polledAt),
        source: RSS_SOURCE,
        country,
        normalizedTerm,
        value: i.approxTraffic ?? 0,
      }));
    if (points.length) {
      await tx
        .insert(schema.trendSeries)
        .values(points)
        .onConflictDoUpdate({
          target: [
            schema.trendSeries.source,
            schema.trendSeries.country,
            schema.trendSeries.normalizedTerm,
            schema.trendSeries.ts,
          ],
          set: { value: sql`excluded.value` },
        });
    }
  });

  await poll({ lastSucceededAt: polledAt, lastError: null, itemCount: byTerm.size });
  return { country, items: byTerm.size };
}

/** Cached shape in Redis (JSON): dates as ISO strings. */
export type CachedKeywordInterest = Omit<KeywordInterest, "points" | "fetchedAt"> & {
  fetchedAt: string;
  points: { ts: string; value: number }[];
};

/** Redis counter of paid vendor reads on one UTC day. */
const vendorCallsKey = (now: Date) =>
  `surge:trends-keyword:calls:${now.toISOString().slice(0, 10)}`;

/** Seconds until the next UTC midnight (at least a minute). */
const untilMidnightS = (now: Date) => {
  const next = new Date(now);
  next.setUTCHours(24, 0, 0, 0);
  return Math.max(60, Math.ceil((next.getTime() - now.getTime()) / 1000));
};

/**
 * Claims one of the day's paid vendor reads: false once `limit` reads have
 * been made today (UTC), so the paid API is never called past the cap.
 */
export async function claimVendorCall(redis: Redis, limit: number, now = new Date()) {
  const key = vendorCallsKey(now);
  const n = await redis.incr(key);
  if (n === 1) await redis.expire(key, 2 * 24 * 3600);
  return n <= limit;
}

/**
 * Keyword interest for one term in one country: served from Redis for a
 * day, otherwise read from the trend vendor, stored in trend_series and
 * cached. With a `dailyLimit` (paid vendors), reads past the day's cap are
 * not made: an empty result is cached until midnight UTC instead, so the
 * page says the figures aren't available rather than waiting.
 */
export async function keywordInterestJob(
  {
    db,
    redis,
    vendor,
    dailyLimit,
    now = () => new Date(),
  }: { db: Db; redis: Redis; vendor: TrendVendor; dailyLimit?: number; now?: () => Date },
  term: string,
  country: string,
): Promise<{ cached: boolean; limited?: boolean; data: CachedKeywordInterest }> {
  const normalized = normalizeTerm(term);
  const key = keywordCacheKey(country, normalized);
  const hit = await redis.get(key);
  if (hit) return { cached: true, data: JSON.parse(hit) as CachedKeywordInterest };

  if (dailyLimit !== undefined && !(await claimVendorCall(redis, dailyLimit, now()))) {
    const data: CachedKeywordInterest = {
      term,
      country: country.toUpperCase(),
      vendor: vendor.name,
      sample: false,
      fetchedAt: now().toISOString(),
      points: [],
    };
    await redis.set(key, JSON.stringify(data), "EX", untilMidnightS(now()));
    return { cached: false, limited: true, data };
  }

  const interest = await vendor.keywordInterest(term, country, {
    signal: AbortSignal.timeout(20_000),
  });
  const source = `vendor:${vendor.name}`;
  if (interest.points.length) {
    await db
      .insert(schema.trendSeries)
      .values(
        interest.points.map((p) => ({
          ts: p.ts,
          source,
          country: interest.country,
          normalizedTerm: normalized,
          value: p.value,
        })),
      )
      .onConflictDoUpdate({
        target: [
          schema.trendSeries.source,
          schema.trendSeries.country,
          schema.trendSeries.normalizedTerm,
          schema.trendSeries.ts,
        ],
        set: { value: sql`excluded.value` },
      });
  }

  const data: CachedKeywordInterest = {
    ...interest,
    fetchedAt: interest.fetchedAt.toISOString(),
    points: interest.points.map((p) => ({ ts: p.ts.toISOString(), value: p.value })),
  };
  await redis.set(key, JSON.stringify(data), "EX", KEYWORD_CACHE_TTL_S);
  return { cached: false, data };
}
