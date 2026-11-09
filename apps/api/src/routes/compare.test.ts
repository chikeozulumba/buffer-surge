import { schema } from "@surge/db";
import {
  comparisonRequestStatus,
  comparisonResponse,
  comparisonsResponse,
  createComparisonResponse,
  type ForecastPayload,
  trendsLookupResponse,
} from "@surge/shared";
import { eq, inArray } from "drizzle-orm";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUFFER_ACCOUNT, bufferHandlers } from "../fixtures/buffer.ts";
import { createTestApp, signIn } from "../test-utils.ts";

const OWNER = { ...BUFFER_ACCOUNT, id: "buf_cmp_owner", email: "owner@compare-test.surge.dev" };
const OTHER = { ...BUFFER_ACCOUNT, id: "buf_cmp_other", email: "other@compare-test.surge.dev" };
const SOURCE = "compare-test";
const server = setupServer();
const queued: [ForecastPayload, string][] = [];
const jobs = new Map<string, { state: string; result?: unknown }>();
const { app, db, sql } = createTestApp({
  requestForecast: async (payload, jobId) => {
    queued.push([payload, jobId]);
  },
  forecastJobState: async (jobId) => jobs.get(jobId) ?? null,
});
let cookie = "";
let otherCookie = "";
let ownerId = "";
let postId = "";
let unforecast = "";
const trendIds: string[] = [];

beforeAll(async () => {
  server.listen({ onUnhandledRequest: "error" });
  const record = { tokenRequests: [], graphql: [] };
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email, OTHER.email]));
  await db.delete(schema.trends).where(eq(schema.trends.source, SOURCE));
  server.resetHandlers(...bufferHandlers(record, OWNER));
  cookie = (await signIn(app)).header();
  server.resetHandlers(...bufferHandlers(record, OTHER));
  otherCookie = (await signIn(app)).header();
  const [owner] = await db.select().from(schema.user).where(eq(schema.user.email, OWNER.email));
  ownerId = owner?.id ?? "";
  const [channel] = await db
    .insert(schema.bufferChannels)
    .values({
      userId: ownerId,
      bufferChannelId: "ch_cmp",
      organizationId: "o",
      name: "studio",
      service: "instagram",
    })
    .returning();
  const post = async (bufferPostId: string) => {
    const [p] = await db
      .insert(schema.posts)
      .values({
        userId: ownerId,
        channelId: channel?.id ?? "",
        bufferPostId,
        organizationId: "o",
        status: "scheduled",
        service: "instagram",
        text: "Autumn knitwear drops Friday #autumn",
        contentHash: "v1",
        bufferCreatedAt: new Date(),
        bufferUpdatedAt: new Date(),
      })
      .returning();
    return p?.id ?? "";
  };
  postId = await post("p_cmp1");
  unforecast = await post("p_cmp2");
  const [forecast] = await db
    .insert(schema.forecasts)
    .values({
      postId,
      userId: ownerId,
      contentHash: "v1",
      reason: "new",
      modelVersion: "baseline-v1",
      method: "channel-baseline",
      targetMetric: "impressions",
      days: Array.from({ length: 8 }, (_, day) => ({ day, p10: 500, p50: 1000, p90: 2000 })),
      drivers: [],
      explanation: "",
      topics: [],
      llmMode: "offline",
    })
    .returning();
  const at = new Date();
  const trends = await db
    .insert(schema.trends)
    .values(
      [
        ["autumn knitwear", "GB"],
        ["cosy season", "NG"],
      ].map(([term, country]) => ({
        source: SOURCE,
        country: country ?? "GB",
        term: term ?? "",
        normalizedTerm: `${SOURCE} ${term}`,
        approxTraffic: 1000,
        startedAt: at,
        firstSeenAt: at,
        lastSeenAt: at,
        expiresAt: new Date(at.getTime() + 3_600_000),
      })),
    )
    .returning();
  trendIds.push(...trends.map((t) => t.id));
  // A finished comparison, as the ML worker writes it.
  await db.insert(schema.trendComparisons).values({
    postId,
    userId: ownerId,
    contentHash: "v1",
    forecastId: forecast?.id ?? null,
    trendIds,
    targetMetric: "impressions",
    base: { p10: 500, p50: 1000, p90: 2000 },
    combined: {
      p10: 560,
      p50: 1120,
      p90: 2240,
      lift: 0.12,
      fit: 0.8,
      sensitive: false,
      sensitiveReason: null,
    },
    trends: [
      {
        trendId: trendIds[0] ?? "",
        term: "autumn knitwear",
        source: SOURCE,
        country: "GB",
        approxTraffic: 1000,
        similarity: 0.7,
        fit: 0.8,
        matched: true,
        lift: 0.12,
        p50: 1120,
      },
    ],
    basis: "typical",
    llmMode: "offline",
  });
});
afterAll(async () => {
  server.close();
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email, OTHER.email]));
  await db.delete(schema.trends).where(eq(schema.trends.source, SOURCE));
  await sql.end();
});

const ask = (body: unknown, c = cookie) =>
  app.request("/api/comparisons", {
    method: "POST",
    headers: { cookie: c, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("compare", () => {
  it("queues a comparison of the user's post with up to five trends", async () => {
    const res = await ask({ postId, trendIds });
    expect(res.status).toBe(202);
    const { jobId } = createComparisonResponse.parse(await res.json());
    expect(jobId).toMatch(new RegExp(`^compare-${postId}-[0-9a-f]{12}-m\\d+$`));
    expect(queued.at(-1)).toEqual([{ postId, reason: "compare", trendIds }, jobId]);

    const status = (j: string, c = cookie) =>
      app.request(`/api/comparisons/requests/${j}`, { headers: { cookie: c } });
    expect(comparisonRequestStatus.parse(await (await status(jobId)).json()).state).toBe("unknown");
    jobs.set(jobId, { state: "completed", result: { status: "compared", comparisonId: "c1" } });
    expect(comparisonRequestStatus.parse(await (await status(jobId)).json())).toEqual({
      state: "done",
      comparisonId: "c1",
      message: null,
    });
    jobs.set(jobId, { state: "completed", result: { status: "skipped", reason: "no-trends" } });
    const skipped = comparisonRequestStatus.parse(await (await status(jobId)).json());
    expect(skipped.message).toMatch(/no longer in Forecast/);
    // Someone else's post: not found.
    expect((await status(jobId, otherCookie)).status).toBe(404);
  });

  it("rejects bad requests, other users' posts, unknown trends and posts without a forecast", async () => {
    expect((await ask({ postId, trendIds: [] })).status).toBe(400);
    expect((await ask({ postId, trendIds: [trendIds[0], trendIds[0]] })).status).toBe(400);
    expect((await ask({ postId, trendIds }, otherCookie)).status).toBe(404);
    const unknown = "00000000-0000-4000-8000-000000000000";
    expect((await ask({ postId, trendIds: [unknown] })).status).toBe(409);
    expect((await ask({ postId: unforecast, trendIds })).status).toBe(409);
  });

  it("lists and reads the user's comparisons, with the post and whether it changed", async () => {
    const list = comparisonsResponse.parse(
      await (await app.request("/api/comparisons", { headers: { cookie } })).json(),
    ).comparisons;
    expect(list).toHaveLength(1);
    const [first] = list;
    expect(first?.post).toMatchObject({ id: postId, service: "instagram", channel: "studio" });
    expect(first?.combined.lift).toBe(0.12);
    expect(first?.stale).toBe(false);
    const one = await app.request(`/api/comparisons/${first?.id}`, { headers: { cookie } });
    expect(comparisonResponse.parse(await one.json()).comparison.id).toBe(first?.id);
    const theirs = await app.request(`/api/comparisons/${first?.id}`, {
      headers: { cookie: otherCookie },
    });
    expect(theirs.status).toBe(404);
    const none = await app.request("/api/comparisons", { headers: { cookie: otherCookie } });
    expect(comparisonsResponse.parse(await none.json()).comparisons).toEqual([]);

    await db.update(schema.posts).set({ contentHash: "v2" }).where(eq(schema.posts.id, postId));
    const after = comparisonsResponse.parse(
      await (await app.request("/api/comparisons", { headers: { cookie } })).json(),
    );
    expect(after.comparisons[0]?.stale).toBe(true);
  });

  it("looks trends up by id across countries, with their source", async () => {
    const res = await app.request(`/api/trends/lookup?ids=${trendIds.join(",")}`, {
      headers: { cookie },
    });
    const { trends } = trendsLookupResponse.parse(await res.json());
    expect(trends.map((t) => [t.term, t.country, t.source])).toEqual([
      ["autumn knitwear", "GB", SOURCE],
      ["cosy season", "NG", SOURCE],
    ]);
    const bad = await app.request("/api/trends/lookup?ids=nope", { headers: { cookie } });
    expect(bad.status).toBe(400);
  });
});
