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

  it("needs a session", async () => {
    expect((await app.request("/api/accuracy")).status).toBe(401);
  });
});
