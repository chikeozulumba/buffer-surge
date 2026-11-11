import { schema } from "@surge/db";
import { channelBreakdown } from "@surge/shared";
import { eq, inArray } from "drizzle-orm";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUFFER_ACCOUNT, bufferHandlers } from "../fixtures/buffer.ts";
import { createTestApp, signIn } from "../test-utils.ts";

const OWNER = { ...BUFFER_ACCOUNT, id: "buf_pc_owner", email: "owner@channels-test.surge.dev" };
const OTHER = { ...BUFFER_ACCOUNT, id: "buf_pc_other", email: "other@channels-test.surge.dev" };

const server = setupServer();
const { app, db, sql } = createTestApp();
let cookie = "";
let otherCookie = "";
const ids: Record<string, string> = {};
const HOUR = 3_600_000;
const now = Date.now();
const at = (h: number) => new Date(now + h * HOUR);
const curve = (d7: number) =>
  Array.from({ length: 8 }, (_, day) => ({
    day,
    p10: (d7 / 2) * (day / 7),
    p50: d7 * (day / 7),
    p90: d7 * 2 * (day / 7),
  }));

async function seed(userId: string) {
  const channel = async (key: string, service: string) => {
    const [c] = await db
      .insert(schema.bufferChannels)
      .values({
        userId,
        bufferChannelId: `ch_${key}`,
        organizationId: "org_pc",
        name: key,
        service,
      })
      .returning();
    if (!c) throw new Error("channel");
    return c.id;
  };
  const ig = await channel("ig.studio", "instagram");
  const x = await channel("x.studio", "twitter");
  const li = await channel("li.studio", "linkedin");
  const post = async (
    key: string,
    channelId: string,
    service: string,
    over: Partial<typeof schema.posts.$inferInsert> = {},
  ) => {
    const [p] = await db
      .insert(schema.posts)
      .values({
        userId,
        channelId,
        organizationId: "org_pc",
        service,
        bufferPostId: key,
        status: "scheduled",
        text: "Autumn knitwear drops Friday",
        dueAt: at(24),
        contentHash: key,
        bufferCreatedAt: at(-1),
        bufferUpdatedAt: at(-1),
        ...over,
      })
      .returning();
    if (!p) throw new Error("post");
    ids[key] = p.id;
    return p.id;
  };
  await post("ig", ig, "instagram");
  await post("x", x, "twitter", { bufferCreatedAt: new Date(at(-1).getTime() + 30_000) });
  // Tailored caption, same time: still a sibling.
  await post("li", li, "linkedin", {
    bufferCreatedAt: new Date(at(-1).getTime() + 60_000),
  });
  // Same channel as ig, a day earlier: not a sibling.
  await post("other", ig, "instagram", { bufferCreatedAt: at(-30), dueAt: at(2) });
  // Same text on X, another day: not the same post.
  await post("x-later", x, "twitter", { dueAt: at(48) });

  const [xTrend] = await db
    .insert(schema.trends)
    .values({
      source: "x",
      country: "GB",
      term: "#knitwear",
      normalizedTerm: "knitwear pc test",
      startedAt: at(-2),
      firstSeenAt: at(-2),
      lastSeenAt: at(-1),
      expiresAt: at(3),
    })
    .returning();
  const forecast = (
    postId: string,
    d7: number,
    over: Partial<typeof schema.forecasts.$inferInsert> = {},
  ) => ({
    postId,
    userId,
    contentHash: "",
    reason: "new",
    modelVersion: "v1",
    method: "lightgbm",
    targetMetric: "impressions",
    days: curve(d7),
    drivers: [],
    explanation: "",
    topics: [],
    llmMode: "offline",
    ...over,
  });
  await db.insert(schema.forecasts).values([
    forecast(ids.ig ?? "", 1000, { sources: ["google_trends", "channel_history"] }),
    // X: a 50% trend lift, all of it from an X trend.
    forecast(ids.x ?? "", 1500, {
      sources: ["google_trends", "channel_history", "x"],
      drivers: [{ feature: "trend", label: "Matches a current trend", effect: 0.5 }],
      matchedTrends: [{ trendId: xTrend?.id ?? "", term: "#knitwear", country: "GB", score: 0.8 }],
    }),
  ]);
  // Instagram's usual day-7 result: 500 (three sent posts).
  for (const [n, value] of [400, 500, 600].entries()) {
    const id = await post(`sent${n}`, ig, "instagram", {
      status: "sent",
      sentAt: at(-100 - n),
      bufferCreatedAt: at(-200 - n),
    });
    await db.insert(schema.postMetricsDaily).values({
      postId: id,
      userId,
      day: 7,
      metric: "impressions",
      type: "impressions",
      unit: "count",
      value,
      capturedAt: at(-1),
      syncedAt: at(-1),
    });
  }
}

beforeAll(async () => {
  server.listen({ onUnhandledRequest: "error" });
  const record = { tokenRequests: [], graphql: [] };
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email, OTHER.email]));
  await db.delete(schema.trends).where(eq(schema.trends.normalizedTerm, "knitwear pc test"));
  server.resetHandlers(...bufferHandlers(record, OWNER));
  cookie = (await signIn(app)).header();
  server.resetHandlers(...bufferHandlers(record, OTHER));
  otherCookie = (await signIn(app)).header();
  const [owner] = await db.select().from(schema.user).where(eq(schema.user.email, OWNER.email));
  await seed(owner?.id ?? "");
});

afterAll(async () => {
  server.close();
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email, OTHER.email]));
  await db.delete(schema.trends).where(eq(schema.trends.normalizedTerm, "knitwear pc test"));
  await sql.end();
});

const get = async (key: string, c = cookie) =>
  app.request(`/api/posts/${ids[key]}/channels`, { headers: { cookie: c } });

describe("GET /api/posts/:id/channels", () => {
  it("groups a post with its siblings on other channels", async () => {
    const res = await get("ig");
    expect(res.status).toBe(200);
    const b = channelBreakdown.parse(await res.json());
    expect(b.slices.map((s) => s.service).sort()).toEqual(["instagram", "linkedin", "twitter"]);
    expect(b.slices.find((s) => s.current)?.service).toBe("instagram");
    expect(b.pending).toBe(1); // LinkedIn has no forecast yet
  });

  it("takes X's trend lift out before comparing channels", async () => {
    const b = channelBreakdown.parse(await (await get("x")).json());
    const x = b.slices.find((s) => s.service === "twitter");
    const ig = b.slices.find((s) => s.service === "instagram");
    expect(x?.p50).toBeCloseTo(1500);
    expect(x?.neutralP50).toBeCloseTo(1000);
    expect(x?.share).toBeCloseTo(0.6);
    expect(x?.neutralShare).toBeCloseTo(0.5);
    expect(ig?.neutralShare).toBeCloseTo(0.5);
    expect(b.xAdjusted).toBe(true);
  });

  it("rates a channel against its usual result", async () => {
    const b = channelBreakdown.parse(await (await get("ig")).json());
    const ig = b.slices.find((s) => s.service === "instagram");
    expect(ig?.usual).toBe(500);
    expect(ig?.vsUsual).toBeCloseTo(2);
    expect(ig?.rating).toBe("strong");
    expect(b.slices.find((s) => s.service === "twitter")?.rating).toBe("new");
  });

  it("only shows the user's own posts", async () => {
    expect((await get("ig", otherCookie)).status).toBe(404);
  });
});
