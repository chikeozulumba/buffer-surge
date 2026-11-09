import { schema } from "@surge/db";
import { benchmarkResponse, preferencesResponse } from "@surge/shared";
import { eq, inArray } from "drizzle-orm";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUFFER_ACCOUNT, bufferHandlers } from "../fixtures/buffer.ts";
import { createTestApp, signIn } from "../test-utils.ts";

const OWNER = { ...BUFFER_ACCOUNT, id: "buf_bm_owner", email: "owner@benchmarks-test.surge.dev" };
const SERVICE = "benchapi"; // test-only platform name
const server = setupServer();
const { app, db, sql } = createTestApp();
let cookie = "";
let postId = "";

beforeAll(async () => {
  server.listen({ onUnhandledRequest: "error" });
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email]));
  await db.delete(schema.benchmarks).where(eq(schema.benchmarks.service, SERVICE));
  server.resetHandlers(...bufferHandlers({ tokenRequests: [], graphql: [] }, OWNER));
  cookie = (await signIn(app)).header();
  const [u] = await db.select().from(schema.user).where(eq(schema.user.email, OWNER.email));
  const userId = u?.id ?? "";
  await db.insert(schema.userPreferences).values({ userId, targetCountries: ["GB"] });
  const [ch] = await db
    .insert(schema.bufferChannels)
    .values({
      userId,
      bufferChannelId: "ch_bm",
      organizationId: "o",
      name: "c",
      service: SERVICE,
      timezone: "Europe/London",
    })
    .returning();
  const [p] = await db
    .insert(schema.posts)
    .values({
      userId,
      channelId: ch?.id ?? "",
      bufferPostId: "p_bm",
      organizationId: "o",
      status: "scheduled",
      service: SERVICE,
      text: "Video drop",
      assets: [{ mimeType: "video/mp4" }],
      dueAt: new Date("2026-11-12T19:00:00Z"), // 19:00 in London: evening
      contentHash: "h",
      bufferCreatedAt: new Date(),
      bufferUpdatedAt: new Date(),
    } as typeof schema.posts.$inferInsert)
    .returning();
  postId = p?.id ?? "";
  await db.insert(schema.forecasts).values({
    postId,
    userId,
    contentHash: "h",
    reason: "new",
    modelVersion: "baseline-v1",
    method: "channel-baseline",
    targetMetric: "views",
    days: Array.from({ length: 8 }, (_, day) => ({ day, p10: 900, p50: 4000, p90: 9000 })),
    drivers: [],
    explanation: "",
    topics: [],
    llmMode: "offline",
  });
});
afterAll(async () => {
  server.close();
  await db.delete(schema.benchmarks).where(eq(schema.benchmarks.service, SERVICE));
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email]));
  await sql.end();
});

const get = async () =>
  benchmarkResponse.parse(
    await (await app.request(`/api/posts/${postId}/benchmark`, { headers: { cookie } })).json(),
  );
const group = (contentType: string, daypart: string, p50: number) => ({
  service: SERVICE,
  metric: "views",
  contentType,
  daypart,
  accounts: 24,
  posts: 300,
  p25: p50 / 2,
  p50,
  p75: p50 * 1.5,
  computedAt: new Date(),
});

describe("benchmarks", () => {
  it("is off by default, and the switch is saved", async () => {
    expect(await get()).toEqual({ sharing: false, benchmark: null });
    const res = await app.request("/api/preferences/benchmarks", {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ share: true }),
    });
    expect(preferencesResponse.parse(await res.json()).shareBenchmarks).toBe(true);
    expect((await get()).sharing).toBe(true);
  });

  it("picks the most specific group there is, and places the forecast in it", async () => {
    await db
      .insert(schema.benchmarks)
      .values([group("any", "any", 1000), group("video", "any", 2000)]);
    expect((await get()).benchmark).toMatchObject({
      contentType: "video",
      daypart: "any",
      position: "above",
    });
    await db.insert(schema.benchmarks).values(group("video", "evening", 3500));
    expect((await get()).benchmark).toMatchObject({
      contentType: "video",
      daypart: "evening",
      accounts: 24,
      p50: 3500,
      position: "typical",
    });
  });
});
