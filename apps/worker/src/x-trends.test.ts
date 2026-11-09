import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { schema } from "@surge/db";
import { QUEUES, X_SOURCE, X_TREND_TTL_MS, X_WOEIDS } from "@surge/shared";
import { X_TRENDS_URL } from "@surge/sources";
import { Queue } from "bullmq";
import { and, eq, inArray } from "drizzle-orm";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createRedis } from "./redis.ts";
import { reconcileXTrends } from "./schedule.ts";
import { cleanup, createConnection, createTestDb } from "./test-utils.ts";
import { pollXTrends } from "./x-trends.ts";

// A test-only country code, so real trends in the same database are untouched.
const C = "Q3";
const body = JSON.parse(
  await readFile(
    new URL("../../../packages/sources/src/fixtures/x-trends-ng.json", import.meta.url),
    "utf8",
  ),
);
const calls: { woeid: string; auth: string | null }[] = [];
const server = setupServer(
  http.get(`${X_TRENDS_URL}/:woeid`, ({ request, params }) => {
    calls.push({ woeid: String(params.woeid), auth: request.headers.get("authorization") });
    return HttpResponse.json(body);
  }),
);
const { db, sql } = createTestDb();

async function wipe() {
  await db.delete(schema.trends).where(eq(schema.trends.country, C));
  await db.delete(schema.trendSeries).where(eq(schema.trendSeries.country, C));
}
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(async () => {
  calls.length = 0;
  await wipe();
});
afterAll(async () => {
  server.close();
  await wipe();
  await cleanup(db);
  await sql.end();
});

describe("pollXTrends", () => {
  const t0 = new Date("2026-11-09T10:20:00Z");

  it("stores X trends beside Google's, with post counts and a 4-hour expiry", async () => {
    const r = await pollXTrends({ db, bearerToken: "tok", now: () => t0 }, C, 23424908);
    expect(r).toEqual({ country: C, items: 4 });
    expect(calls).toEqual([{ woeid: "23424908", auth: "Bearer tok" }]);
    const rows = await db
      .select()
      .from(schema.trends)
      .where(and(eq(schema.trends.country, C), eq(schema.trends.source, X_SOURCE)));
    expect(rows).toHaveLength(4);
    const eagles = rows.find((t) => t.term === "Super Eagles");
    expect(eagles).toMatchObject({ approxTraffic: 96400, news: [] });
    expect(eagles?.expiresAt.getTime()).toBe(t0.getTime() + X_TREND_TTL_MS);
    // Trends without a post count get no series point.
    const series = await db
      .select()
      .from(schema.trendSeries)
      .where(inArray(schema.trendSeries.country, [C]));
    expect(series).toHaveLength(3);
    expect(series.every((p) => p.source === X_SOURCE)).toBe(true);
  });

  it("skips countries X doesn't publish trends for", async () => {
    expect(await pollXTrends({ db, bearerToken: "tok" }, C)).toEqual({
      country: C,
      items: 0,
      skipped: "unsupported",
    });
    expect(calls).toHaveLength(0);
  });
});

describe("reconcileXTrends", () => {
  it("schedules targeted countries X supports every 3 hours", async () => {
    const { userId } = await createConnection(db);
    // NG has X trends; Q3 (test-only) doesn't.
    await db.insert(schema.userPreferences).values({ userId, targetCountries: ["NG", "Q3"] });
    const targeted = await db.select().from(schema.userPreferences);
    const expected = new Set(
      targeted.flatMap((t) => t.targetCountries).filter((c) => X_WOEIDS[c] !== undefined),
    );
    const connection = createRedis(process.env.REDIS_URL ?? "redis://localhost:6379");
    const queue = new Queue(QUEUES.xTrends, {
      connection,
      prefix: `surge-test-${randomUUID().slice(0, 8)}`,
    });
    try {
      const now = () => new Date("2026-11-09T10:20:00Z");
      const a = await reconcileXTrends(db, queue, now);
      await reconcileXTrends(db, queue, now);
      expect(a.countries).toBe(expected.size);
      const keys = (await queue.getJobSchedulers()).map((s) => s.key);
      expect(keys).toContain("x-trends-NG");
      expect(keys).not.toContain("x-trends-Q3");
      const schedulers = await queue.getJobSchedulers();
      expect(schedulers.every((s) => s.every === 3 * 3_600_000)).toBe(true);
      // Second call in the same slot: no duplicate immediate polls.
      const slot = Math.floor(now().getTime() / (3 * 3_600_000));
      const immediate = (await queue.getJobs(["waiting"])).filter((j) =>
        j.id?.endsWith(`-s${slot}`),
      );
      expect(immediate.length).toBe(a.polledNow);
    } finally {
      await queue.obliterate({ force: true });
      await queue.close();
      connection.disconnect();
    }
  });
});
