import { schema } from "@surge/db";
import { accuracyResponse } from "@surge/shared";
import { eq } from "drizzle-orm";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUFFER_ACCOUNT, bufferHandlers } from "../fixtures/buffer.ts";
import { createTestApp, signIn } from "../test-utils.ts";

const OWNER = { ...BUFFER_ACCOUNT, id: "buf_acc_owner", email: "owner@accuracy-test.surge.dev" };
const DAY = 86_400_000;
const server = setupServer();
const { app, db, sql } = createTestApp();
let cookie = "";

beforeAll(async () => {
  server.listen({ onUnhandledRequest: "error" });
  await db.delete(schema.user).where(eq(schema.user.email, OWNER.email));
  server.resetHandlers(...bufferHandlers({ tokenRequests: [], graphql: [] }, OWNER));
  cookie = (await signIn(app)).header();
  const [u] = await db.select().from(schema.user).where(eq(schema.user.email, OWNER.email));
  const userId = u?.id ?? "";
  const [channel] = await db
    .insert(schema.bufferChannels)
    .values({
      userId,
      bufferChannelId: "ch_acc",
      organizationId: "o",
      name: "studio",
      service: "instagram",
    })
    .returning();
  const now = Date.now();
  const post = async (key: string, sentDaysAgo: number, total?: number) => {
    const sentAt = new Date(now - sentDaysAgo * DAY);
    const [p] = await db
      .insert(schema.posts)
      .values({
        userId,
        channelId: channel?.id ?? "",
        bufferPostId: key,
        organizationId: "o",
        status: "sent",
        service: "instagram",
        text: `Post ${key}`,
        contentHash: key,
        sentAt,
        bufferCreatedAt: new Date(sentAt.getTime() - DAY),
        bufferUpdatedAt: sentAt,
        metrics:
          total === undefined
            ? null
            : [{ name: "impressions", type: "impressions", unit: "count", value: total }],
      })
      .returning();
    return { id: p?.id ?? "", sentAt };
  };
  const forecast = (postId: string, createdAt: Date, method = "channel-baseline") => ({
    postId,
    userId,
    contentHash: "x",
    reason: "new",
    modelVersion: "baseline-v1",
    method,
    targetMetric: "impressions",
    days: Array.from({ length: 8 }, (_, day) => ({ day, p10: 500, p50: 1000, p90: 2000 })),
    drivers: [],
    explanation: "",
    topics: [],
    llmMode: "offline",
    createdAt,
  });
  // A: day 7 recorded on the day; forecast made before it went out.
  const a = await post("acc_a", 10);
  // B: an older post known by its total; a typical estimate beforehand.
  const b = await post("acc_b", 30, 3000);
  // C: still in its first week.
  const c = await post("acc_c", 2, 400);
  // D: forecast only after it went out: not counted.
  const d = await post("acc_d", 20, 900);
  await db.insert(schema.forecasts).values([
    forecast(a.id, new Date(a.sentAt.getTime() - DAY)),
    forecast(a.id, new Date(a.sentAt.getTime() + DAY)), // after: ignored
    forecast(b.id, new Date(b.sentAt.getTime() - DAY), "service-prior"),
    forecast(c.id, new Date(c.sentAt.getTime() - DAY)),
    forecast(d.id, new Date(d.sentAt.getTime() + DAY)),
  ]);
  await db.insert(schema.postMetricsDaily).values({
    postId: a.id,
    userId,
    day: 7,
    metric: "impressions",
    type: "impressions",
    unit: "count",
    value: 1200,
    capturedAt: new Date(),
    syncedAt: new Date(),
  });
});
afterAll(async () => {
  server.close();
  await db.delete(schema.user).where(eq(schema.user.email, OWNER.email));
  await sql.end();
});

describe("accuracy", () => {
  it("compares forecasts made before posting with day-7 results", async () => {
    const res = await app.request("/api/accuracy", { headers: { cookie } });
    const body = accuracyResponse.parse(await res.json());
    expect(body.recent.map((p) => [p.preview, p.source, p.verdict, p.error])).toEqual([
      ["Post acc_a", "snapshot", "within", 0.2],
      ["Post acc_b", "settled", "above", 2],
    ]);
    expect(body.overall).toEqual({ posts: 2, medianError: 1.1, bias: 1.1, insideRange: 0.5 });
    expect(body.byMethod.map((m) => [m.method, m.posts, m.insideRange])).toEqual([
      ["channel-baseline", 1, 1],
      ["service-prior", 1, 0],
    ]);
    expect(body.pending).toBe(1);
    expect(body.unforecast).toBe(1);
  });

  it("measures how well alert scores anticipated trends", async () => {
    const [u] = await db.select().from(schema.user).where(eq(schema.user.email, OWNER.email));
    const userId = u?.id ?? "";
    const [post] = await db
      .select()
      .from(schema.posts)
      .where(eq(schema.posts.userId, userId))
      .limit(1);
    const [alert] = await db
      .insert(schema.alerts)
      .values({
        userId,
        postId: post?.id ?? "",
        countries: ["GB"],
        sources: ["google"],
        status: "ended",
      })
      .returning();
    const alertId = alert?.id ?? "";
    await db
      .insert(schema.alertKeywords)
      .values({
        alertId,
        rank: 1,
        keyword: "autumn knitwear",
        normalized: "autumn knitwear",
        origin: "user",
      });
    const t0 = Date.now() - 2 * DAY;
    const at = (h: number) => new Date(t0 + h * 3_600_000);
    // 80 at 0h (the trend comes at 2h: a hit), 75 at 10h (nothing follows: a miss), 40 at 20h.
    await db.insert(schema.alertChecks).values(
      [
        [0, 80],
        [10, 75],
        [20, 40],
      ].map(([h, score]) => ({
        alertId,
        checkedAt: at(h ?? 0),
        score: score ?? 0,
        breakdown: { keywords: [], sensitiveReason: null },
        sourcesUsed: ["google"],
      })),
    );
    const trend = (term: string, h: number) => ({
      source: "accuracy-test",
      country: "GB",
      term,
      normalizedTerm: term,
      startedAt: at(h),
      firstSeenAt: at(h),
      lastSeenAt: at(h + 1),
      expiresAt: at(h + 3),
    });
    // Two appearances while it watched: the first flagged in time, the second not.
    await db
      .insert(schema.trends)
      .values([trend("autumn knitwear sale", 2), trend("autumn knitwear", 18)]);
    try {
      const res = await app.request("/api/accuracy", { headers: { cookie } });
      const body = accuracyResponse.parse(await res.json());
      expect(body.alerts).toEqual({
        checks: 3,
        flagged: 2,
        precision: 0.5,
        appearances: 2,
        caught: 1,
        recall: 0.5,
      });
    } finally {
      await db.delete(schema.trends).where(eq(schema.trends.source, "accuracy-test"));
    }
  });

  it("needs a session", async () => {
    expect((await app.request("/api/accuracy")).status).toBe(401);
  });
});
