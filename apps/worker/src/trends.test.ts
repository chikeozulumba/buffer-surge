import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { schema } from "@surge/db";
import { keywordCacheKey, QUEUES, TREND_TTL_MS } from "@surge/shared";
import {
  createFakeTrendVendor,
  normalizeTerm,
  TRENDING_NOW_RSS_URL,
  type TrendVendor,
} from "@surge/sources";
import { Queue } from "bullmq";
import { and, eq, inArray } from "drizzle-orm";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createRedis } from "./redis.ts";
import { reconcileTrends } from "./schedule.ts";
import { cleanup, createConnection, createTestDb } from "./test-utils.ts";
import { keywordInterestJob, pollTrendingNow, RSS_SOURCE } from "./trends.ts";

// Test-only country codes, so real polls in the same database are untouched.
const C1 = "Q1";
const C2 = "Q2";

const fixtureXml = await readFile(
  new URL("../../../packages/sources/src/fixtures/trending-now-us.xml", import.meta.url),
  "utf8",
);
let feed = fixtureXml;
let feedStatus = 200;
const requested: string[] = [];

const server = setupServer(
  http.get(TRENDING_NOW_RSS_URL, ({ request }) => {
    requested.push(new URL(request.url).searchParams.get("geo") ?? "");
    if (feedStatus !== 200) return new HttpResponse("unavailable", { status: feedStatus });
    return new HttpResponse(feed, { headers: { "content-type": "text/xml" } });
  }),
);
const { db, sql } = createTestDb();
const redis = createRedis(process.env.REDIS_URL ?? "redis://localhost:6379");

async function wipe() {
  await db.delete(schema.trends).where(inArray(schema.trends.country, [C1, C2]));
  await db.delete(schema.trendSeries).where(inArray(schema.trendSeries.country, [C1, C2]));
  await db.delete(schema.trendPollState).where(inArray(schema.trendPollState.country, [C1, C2]));
}

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(async () => {
  feed = fixtureXml;
  feedStatus = 200;
  requested.length = 0;
  await wipe();
});
afterAll(async () => {
  server.close();
  await wipe();
  await cleanup(db);
  redis.disconnect();
  await sql.end();
});

const trendsIn = (country: string) =>
  db.select().from(schema.trends).where(eq(schema.trends.country, country));

describe("pollTrendingNow", () => {
  const t0 = new Date("2026-11-03T23:05:00Z");

  it("stores the feed's trends with a two-hour expiry and their traffic", async () => {
    const result = await pollTrendingNow({ db, now: () => t0 }, C1);
    expect(result).toEqual({ country: C1, items: 10 });
    expect(requested).toEqual([C1]);

    const rows = await trendsIn(C1);
    expect(rows).toHaveLength(10);
    const court = rows.find((r) => r.normalizedTerm === "supreme court");
    expect(court).toMatchObject({ source: RSS_SOURCE, term: "supreme court", approxTraffic: 500 });
    expect(court?.expiresAt.getTime()).toBe(t0.getTime() + TREND_TTL_MS);
    expect(court?.news[0]).toMatchObject({ source: "CNN" });

    const series = await db
      .select()
      .from(schema.trendSeries)
      .where(eq(schema.trendSeries.country, C1));
    expect(series).toHaveLength(10);
    expect(series[0]?.ts.toISOString()).toBe("2026-11-03T23:00:00.000Z");

    const [state] = await db
      .select()
      .from(schema.trendPollState)
      .where(eq(schema.trendPollState.country, C1));
    expect(state).toMatchObject({ lastError: null, itemCount: 10 });
  });

  it("extends trends still in the feed and lets dropped ones run out", async () => {
    await pollTrendingNow({ db, now: () => t0 }, C1);
    // An hour later "supreme court" has dropped out of the feed.
    feed = fixtureXml.replace(/<item>\s*<title>supreme court<\/title>[\s\S]*?<\/item>/, "");
    const t1 = new Date(t0.getTime() + 3_600_000);
    await pollTrendingNow({ db, now: () => t1 }, C1);

    const rows = new Map((await trendsIn(C1)).map((r) => [r.normalizedTerm, r]));
    expect(rows.get("supreme court")?.expiresAt.getTime()).toBe(t0.getTime() + TREND_TTL_MS);
    const kept = rows.get("ken burns");
    expect(kept?.expiresAt.getTime()).toBe(t1.getTime() + TREND_TTL_MS);
    expect(kept?.firstSeenAt).toEqual(t0);

    // Back in the feed long after it expired: a new run, so its clocks restart.
    feed = fixtureXml;
    const t2 = new Date(t0.getTime() + 6 * 3_600_000);
    await pollTrendingNow({ db, now: () => t2 }, C1);
    const again = (await trendsIn(C1)).find((r) => r.normalizedTerm === "supreme court");
    expect(again?.firstSeenAt).toEqual(t2);
    expect(again?.expiresAt.getTime()).toBe(t2.getTime() + TREND_TTL_MS);

    // Same hour twice: one series point per term and hour.
    await pollTrendingNow({ db, now: () => new Date(t2.getTime() + 60_000) }, C1);
    const court = await db
      .select()
      .from(schema.trendSeries)
      .where(
        and(
          eq(schema.trendSeries.country, C1),
          eq(schema.trendSeries.normalizedTerm, "supreme court"),
        ),
      );
    expect(court.map((p) => p.ts.toISOString()).sort()).toEqual([
      "2026-11-03T23:00:00.000Z",
      "2026-11-04T05:00:00.000Z",
    ]);
  });

  it("records a failed poll and keeps the previous trends", async () => {
    await pollTrendingNow({ db, now: () => t0 }, C2);
    feedStatus = 503;
    await expect(
      pollTrendingNow({ db, now: () => new Date(t0.getTime() + 3_600_000) }, C2),
    ).rejects.toThrow("503");
    const [state] = await db
      .select()
      .from(schema.trendPollState)
      .where(eq(schema.trendPollState.country, C2));
    expect(state?.lastError).toMatch(/503/);
    expect(state?.lastSucceededAt).toEqual(t0);
    expect(await trendsIn(C2)).toHaveLength(10);
  });
});

describe("keywordInterestJob", () => {
  it("reads the vendor once, then serves the cache for a day", async () => {
    const fake = createFakeTrendVendor({ now: () => new Date("2026-11-03T12:00:00Z") });
    const vendor: TrendVendor = { name: fake.name, keywordInterest: vi.fn(fake.keywordInterest) };
    const term = `Surge Test ${randomUUID().slice(0, 8)}`;

    const first = await keywordInterestJob({ db, redis, vendor }, term, C1);
    const second = await keywordInterestJob({ db, redis, vendor }, term.toUpperCase(), C1);
    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(second.data.points).toEqual(first.data.points);
    expect(vendor.keywordInterest).toHaveBeenCalledTimes(1);

    const key = keywordCacheKey(C1, term.toLowerCase());
    const ttl = await redis.ttl(key);
    expect(ttl).toBeGreaterThan(24 * 3600 - 100);
    expect(ttl).toBeLessThanOrEqual(24 * 3600);

    const series = await db
      .select()
      .from(schema.trendSeries)
      .where(and(eq(schema.trendSeries.country, C1), eq(schema.trendSeries.source, "vendor:fake")));
    expect(series).toHaveLength(7 * 24);
    await redis.del(key);
  });

  it("stops calling a paid vendor once the day's limit is spent", async () => {
    // A day no real run uses; its counter is cleared first.
    const day = new Date("2031-05-14T22:00:00Z");
    const callsKey = `surge:trends-keyword:calls:${day.toISOString().slice(0, 10)}`;
    await redis.del(callsKey);
    const fake = createFakeTrendVendor({ now: () => day });
    const vendor: TrendVendor = { name: "paid", keywordInterest: vi.fn(fake.keywordInterest) };
    const deps = { db, redis, vendor, dailyLimit: 2, now: () => day };
    const terms = [0, 1, 2].map((i) => `Surge Cap ${randomUUID().slice(0, 8)} ${i}`);

    const results = [];
    for (const term of terms) results.push(await keywordInterestJob(deps, term, C1));

    expect(vendor.keywordInterest).toHaveBeenCalledTimes(2);
    expect(results.map((r) => r.limited ?? false)).toEqual([false, false, true]);
    const capped = results[2]?.data;
    expect(capped?.points).toEqual([]);
    expect(capped?.sample).toBe(false);
    // Cached until midnight UTC (2 h away), so the page stops waiting.
    const ttl = await redis.ttl(keywordCacheKey(C1, normalizeTerm(terms[2] ?? "")));
    expect(ttl).toBeGreaterThan(7000);
    expect(ttl).toBeLessThanOrEqual(7200);
    // A cached term is still served past the cap.
    const again = await keywordInterestJob(deps, terms[0] ?? "", C1);
    expect(again.cached).toBe(true);
    expect(vendor.keywordInterest).toHaveBeenCalledTimes(2);

    await redis.del(callsKey, ...terms.map((t) => keywordCacheKey(C1, normalizeTerm(t))));
  });
});

describe("reconcileTrends", () => {
  it("schedules only targeted countries hourly and polls stale ones once", async () => {
    const { userId } = await createConnection(db);
    await db.insert(schema.userPreferences).values({ userId, targetCountries: ["KE", "GB"] });
    // Other users in the dev database may target countries too.
    const targeted = await db.select().from(schema.userPreferences);
    const expected = new Set<string>(targeted.flatMap((t) => t.targetCountries));
    const connection = createRedis(process.env.REDIS_URL ?? "redis://localhost:6379");
    const queue = new Queue(QUEUES.trendsRss, {
      connection,
      prefix: `surge-test-${randomUUID().slice(0, 8)}`,
    });
    try {
      const now = () => new Date("2026-11-03T23:05:00Z");
      const a = await reconcileTrends(db, queue, now);
      await reconcileTrends(db, queue, now);
      expect(a.countries).toBe(expected.size);
      expect(expected.has("KE")).toBe(true);
      expect(expected.has("BR")).toBe(targeted.some((t) => t.targetCountries.includes("BR")));

      const schedulers = await queue.getJobSchedulers();
      expect(schedulers.map((s) => s.key).sort()).toEqual(
        [...expected].map((c) => `trends-rss-${c}`).sort(),
      );
      expect(schedulers.every((s) => s.every === 3_600_000)).toBe(true);
      // Same hour, second call: no duplicate immediate polls.
      const waiting = await queue.getJobs(["waiting"]);
      const immediate = waiting.filter((j) =>
        j.id?.endsWith(`-h${Math.floor(now().getTime() / 3_600_000)}`),
      );
      expect(immediate.length).toBe(a.polledNow);
    } finally {
      await queue.obliterate({ force: true });
      await queue.close();
      connection.disconnect();
    }
  });
});
