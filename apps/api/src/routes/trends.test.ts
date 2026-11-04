import { schema } from "@surge/db";
import { keywordCacheKey, keywordInterestResponse, trendsResponse } from "@surge/shared";
import { eq, inArray, like } from "drizzle-orm";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUFFER_ACCOUNT, bufferHandlers } from "../fixtures/buffer.ts";
import { createTestApp, signIn } from "../test-utils.ts";
import type { TrendsDeps } from "./trends.ts";

const ACCOUNT = { ...BUFFER_ACCOUNT, id: "buf_trends", email: "trends@trends-test.surge.dev" };
// Far future: real trends in the same database have long expired by then.
const NOW = new Date("2030-01-01T12:00:00Z");
const COUNTRY = "NG";
const PREFIX = "surge-test ";

const cache = new Map<string, string>();
const enqueued: { payload: unknown; jobId: string }[] = [];
const trends: TrendsDeps = {
  getCached: async (key) => cache.get(key) ?? null,
  enqueueKeyword: async (payload, jobId) => {
    enqueued.push({ payload, jobId });
  },
  now: () => NOW,
};

const server = setupServer(...bufferHandlers({ tokenRequests: [], graphql: [] }, ACCOUNT));
const { app, db, sql } = createTestApp({ trends });
let cookie = "";
const get = (path: string) => app.request(path, { headers: { cookie } });
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);

// The dev worker may have real poll state for this country: keep it and put it back after.
let realPoll: typeof schema.trendPollState.$inferSelect | undefined;

async function wipe() {
  await db.delete(schema.trends).where(like(schema.trends.normalizedTerm, `${PREFIX}%`));
  await db.delete(schema.trendPollState).where(eq(schema.trendPollState.country, COUNTRY));
  await db.delete(schema.user).where(inArray(schema.user.email, [ACCOUNT.email]));
}

beforeAll(async () => {
  server.listen({ onUnhandledRequest: "error" });
  [realPoll] = await db
    .select()
    .from(schema.trendPollState)
    .where(eq(schema.trendPollState.country, COUNTRY));
  await wipe();
  cookie = (await signIn(app)).header();
  const base = {
    source: "google_rss",
    country: COUNTRY,
    startedAt: minutes(-180),
    firstSeenAt: minutes(-180),
  };
  await db.insert(schema.trends).values([
    {
      ...base,
      term: "Big one",
      normalizedTerm: `${PREFIX}big`,
      approxTraffic: 2000,
      lastSeenAt: minutes(-5),
      expiresAt: minutes(115),
      news: [{ title: "Story", url: "https://example.com/s", source: "Example" }],
    },
    {
      ...base,
      term: "Small one",
      normalizedTerm: `${PREFIX}small`,
      approxTraffic: 200,
      lastSeenAt: minutes(-5),
      expiresAt: minutes(115),
    },
    {
      ...base,
      term: "Dropped out",
      normalizedTerm: `${PREFIX}gone`,
      approxTraffic: 5000,
      lastSeenAt: minutes(-150),
      expiresAt: minutes(-30),
    },
  ]);
  await db.insert(schema.trendPollState).values({
    country: COUNTRY,
    lastPolledAt: minutes(-5),
    lastSucceededAt: minutes(-5),
    itemCount: 3,
  });
});
afterAll(async () => {
  server.close();
  await wipe();
  if (realPoll) await db.insert(schema.trendPollState).values(realPoll);
  await sql.end();
});

describe("GET /api/trends", () => {
  it("lists live trends for the country, biggest first, with refresh times", async () => {
    const res = await get(`/api/trends?country=${COUNTRY}`);
    expect(res.status).toBe(200);
    const body = trendsResponse.parse(await res.json());
    expect(body.trends.map((t) => t.term)).toEqual(["Big one", "Small one"]);
    expect(body).toMatchObject({
      country: COUNTRY,
      stale: false,
      refreshedAt: minutes(-5).toISOString(),
      nextRefreshAt: minutes(55).toISOString(),
    });
    expect(body.trends[0]).toMatchObject({
      expiresAt: minutes(115).toISOString(),
      news: [{ source: "Example" }],
    });
  });

  it("flags a failed last poll as stale", async () => {
    await db
      .update(schema.trendPollState)
      .set({ lastPolledAt: minutes(-1), lastError: "503" })
      .where(eq(schema.trendPollState.country, COUNTRY));
    const body = trendsResponse.parse(await (await get(`/api/trends?country=${COUNTRY}`)).json());
    expect(body.stale).toBe(true);
  });

  it("only accepts the polled countries, and needs a session", async () => {
    expect((await get("/api/trends?country=XX")).status).toBe(400);
    // No country and no target countries yet: nothing to default to.
    expect((await get("/api/trends")).status).toBe(400);
    expect((await app.request("/api/trends")).status).toBe(401);
  });
});

describe("GET /api/trends/keyword", () => {
  it("queues a fetch on a miss, deduped per hour, then serves the cache", async () => {
    const miss = await get("/api/trends/keyword?term=Ken%20Burns&country=US");
    expect(miss.status).toBe(202);
    expect(keywordInterestResponse.parse(await miss.json())).toEqual({ status: "pending" });
    await get("/api/trends/keyword?term=ken%20burns&country=US");
    expect(new Set(enqueued.map((e) => e.jobId)).size).toBe(1);
    expect(enqueued[0]?.payload).toEqual({ term: "Ken Burns", country: "US" });
    expect(enqueued[0]?.jobId).not.toContain(":");

    cache.set(
      keywordCacheKey("US", "ken burns"),
      JSON.stringify({
        term: "Ken Burns",
        country: "US",
        vendor: "fake",
        sample: true,
        fetchedAt: NOW.toISOString(),
        points: [{ ts: NOW.toISOString(), value: 100 }],
      }),
    );
    const hit = await get("/api/trends/keyword?term=KEN%20BURNS&country=US");
    expect(hit.status).toBe(200);
    expect(keywordInterestResponse.parse(await hit.json())).toMatchObject({
      status: "ready",
      sample: true,
      points: [{ value: 100 }],
    });
  });

  it("validates the term", async () => {
    expect((await get("/api/trends/keyword?term=%20&country=US")).status).toBe(400);
  });
});
