import { schema } from "@surge/db";
import { forecastVsActual, postForecastResponse, postsResponse } from "@surge/shared";
import { and, eq, inArray } from "drizzle-orm";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUFFER_ACCOUNT, bufferHandlers } from "../fixtures/buffer.ts";
import { createTestApp, signIn } from "../test-utils.ts";

const OWNER = { ...BUFFER_ACCOUNT, id: "buf_fc_owner", email: "owner@forecast-test.surge.dev" };
const OTHER = { ...BUFFER_ACCOUNT, id: "buf_fc_other", email: "other@forecast-test.surge.dev" };

const server = setupServer();
const { app, db, sql } = createTestApp();
let cookie = "";
let otherCookie = "";
let ids: Record<string, string> = {};

const HOUR = 3_600_000;
const now = Date.now();
const at = (hours: number) => new Date(now + hours * HOUR);
const curve = (scale: number) =>
  Array.from({ length: 8 }, (_, day) => ({
    day,
    p10: 50 * scale * (day + 1),
    p50: 100 * scale * (day + 1),
    p90: 200 * scale * (day + 1),
  }));

async function seed(userId: string) {
  const [channel] = await db
    .insert(schema.bufferChannels)
    .values({
      userId,
      bufferChannelId: "ch_fc",
      organizationId: "org_fc",
      name: "ada.studio",
      service: "instagram",
      timezone: "Europe/London",
    })
    .returning();
  if (!channel) throw new Error("channel");
  const base = {
    userId,
    channelId: channel.id,
    organizationId: "org_fc",
    service: "instagram",
    bufferCreatedAt: at(-200),
    bufferUpdatedAt: at(-200),
  };
  const rows = await db
    .insert(schema.posts)
    .values([
      { ...base, bufferPostId: "new", status: "draft", text: "No forecast yet", contentHash: "n1" },
      {
        ...base,
        bufferPostId: "sched",
        status: "scheduled",
        text: "Launch",
        dueAt: at(6),
        contentHash: "s2",
      },
      {
        ...base,
        bufferPostId: "checked",
        status: "scheduled",
        text: "Checked",
        dueAt: at(0.25),
        contentHash: "c1",
      },
      {
        ...base,
        bufferPostId: "sent",
        status: "sent",
        text: "Out",
        dueAt: at(-50),
        sentAt: at(-50),
        contentHash: "x1",
      },
    ])
    .returning();
  ids = Object.fromEntries(rows.map((r) => [r.bufferPostId, r.id]));

  const forecast = (postId: string, over: Partial<typeof schema.forecasts.$inferInsert>) => ({
    postId,
    userId,
    contentHash: "",
    reason: "new",
    modelVersion: "baseline-v1",
    method: "channel-baseline",
    targetMetric: "impressions",
    days: curve(1),
    drivers: [{ feature: "history", label: "Based on this channel's last 4 posts", effect: 0 }],
    explanation: "Expect about 800 impressions in the first 7 days (likely 400–1.6k).",
    topics: ["launch"],
    llmMode: "offline",
    ...over,
  });
  await db.insert(schema.forecasts).values([
    // Scheduled: forecast for older content, so a new one is pending.
    forecast(ids.sched ?? "", {
      contentHash: "s1",
      createdAt: at(-3),
      dueAt: at(6),
      bestSlots: [{ at: at(30).toISOString(), lift: 0.18, basis: "channel" }],
      countryMatches: [{ country: "GB", term: "product launch", score: 0.62 }],
    }),
    // Checked: a forecast, then a re-check that raised the sensitive flag.
    forecast(ids.checked ?? "", { contentHash: "c1", createdAt: at(-20), dueAt: at(0.25) }),
    forecast(ids.checked ?? "", {
      contentHash: "c1",
      createdAt: at(-0.25),
      reason: "pre-publish-recheck",
      dueAt: at(0.25),
      days: curve(0.8),
      sensitive: true,
      sensitiveReason: "Close to a sensitive trend: “storm warning”",
      matchedTrends: [{ trendId: "t1", term: "storm warning", country: "GB", score: 0.5 }],
    }),
    // Sent: the pre-send forecast is the one compared with actuals, not the later one.
    forecast(ids.sent ?? "", { contentHash: "x1", createdAt: at(-60), days: curve(1) }),
    forecast(ids.sent ?? "", { contentHash: "x1", createdAt: at(-10), days: curve(3) }),
  ]);
  await db.insert(schema.postMetricsDaily).values(
    [0, 1].flatMap((day) => [
      {
        postId: ids.sent ?? "",
        userId,
        day,
        metric: "impressions",
        type: "impressions",
        unit: "count",
        value: [120, 500][day] ?? 0,
        capturedAt: at(-50 + 24 * (day + 1)),
        syncedAt: at(-50 + 24 * (day + 1)),
      },
      {
        postId: ids.sent ?? "",
        userId,
        day,
        metric: "likes",
        type: "likes",
        unit: "count",
        value: 9,
        capturedAt: at(-50 + 24 * (day + 1)),
        syncedAt: at(-50 + 24 * (day + 1)),
      },
    ]),
  );
}

beforeAll(async () => {
  server.listen({ onUnhandledRequest: "error" });
  const record = { tokenRequests: [], graphql: [] };
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email, OTHER.email]));
  server.resetHandlers(...bufferHandlers(record, OWNER));
  cookie = (await signIn(app)).header();
  server.resetHandlers(...bufferHandlers(record, OTHER));
  otherCookie = (await signIn(app)).header();
  const [owner] = await db.select().from(schema.user).where(eq(schema.user.email, OWNER.email));
  if (!owner) throw new Error("owner");
  await seed(owner.id);
});
afterAll(async () => {
  server.close();
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email, OTHER.email]));
  await sql.end();
});

async function forecastOf(key: string, c = cookie) {
  const res = await app.request(`/api/posts/${ids[key]}/forecast`, { headers: { cookie: c } });
  return { status: res.status, body: res.status === 200 ? await res.json() : null };
}

describe("GET /api/posts/:id/forecast", () => {
  it("is pending until the first forecast lands", async () => {
    const { body } = await forecastOf("new");
    expect(postForecastResponse.parse(body)).toEqual({
      forecast: null,
      forecasts: [],
      pending: true,
      actual: [],
      recheck: null,
      recheckAt: null,
      revisions: [],
      trendMomentum: [],
    });
  });

  it("returns slots, the map and the re-check time, and flags an out-of-date forecast", async () => {
    const res = postForecastResponse.parse((await forecastOf("sched")).body);
    expect(res.forecast?.current).toBe(false);
    expect(res.pending).toBe(true);
    expect(res.forecast?.bestSlots).toEqual([
      { at: at(30).toISOString(), lift: 0.18, basis: "channel" },
    ]);
    expect(res.forecast?.countryMatches[0]?.country).toBe("GB");
    expect(res.forecast?.days).toHaveLength(8);
    expect(res.recheckAt).toBe(new Date(at(6).getTime() - 30 * 60_000).toISOString());
    expect(res.recheck).toBeNull();
  });

  it("reports what the pre-publish re-check changed", async () => {
    const res = postForecastResponse.parse((await forecastOf("checked")).body);
    expect(res.forecast?.reason).toBe("pre-publish-recheck");
    expect(res.recheckAt).toBeNull();
    expect(res.recheck).toMatchObject({
      sensitive: true,
      newlySensitive: true,
      sensitiveReason: "Close to a sensitive trend: “storm warning”",
      newTrends: ["storm warning"],
    });
    expect(res.recheck?.p50Change).toBeCloseTo(-0.2);
  });

  it("compares a sent post's actuals with the forecast made before it went out", async () => {
    const res = postForecastResponse.parse((await forecastOf("sent")).body);
    expect(res.pending).toBe(false);
    expect(res.forecast?.days[7]?.p50).toBe(800); // the pre-send forecast, not the 3× later one
    expect(res.actual.map((a) => [a.day, a.value])).toEqual([
      [0, 120],
      [1, 500],
    ]);
    const vs = res.forecast && forecastVsActual(res.forecast.days, res.actual);
    expect(vs).toMatchObject({ day: 1, actual: 500, verdict: "above", within: 1, of: 2 });
  });

  it("lists forecast revisions and the matched trends' recent search traffic", async () => {
    const [trend] = await db
      .insert(schema.trends)
      .values({
        source: "google_rss",
        country: "GB",
        term: "storm warning",
        normalizedTerm: "fc-test storm warning",
        approxTraffic: 2000,
        startedAt: at(-30),
        firstSeenAt: at(-30),
        lastSeenAt: at(0),
        expiresAt: at(2),
      })
      .returning();
    await db.insert(schema.trendSeries).values(
      [-30, -20, -10, -1].map((h, i) => ({
        ts: at(h),
        source: "google_rss",
        country: "GB",
        normalizedTerm: "fc-test storm warning",
        value: 1000 * (i + 1),
      })),
    );
    await db
      .update(schema.forecasts)
      .set({
        matchedTrends: [
          { trendId: trend?.id ?? "", term: "storm warning", country: "GB", score: 0.5 },
        ],
      })
      .where(
        and(
          eq(schema.forecasts.postId, ids.checked ?? ""),
          eq(schema.forecasts.reason, "pre-publish-recheck"),
        ),
      );
    try {
      const res = postForecastResponse.parse((await forecastOf("checked")).body);
      expect(res.revisions.map((r) => [r.reason, r.p50])).toEqual([
        ["new", 800],
        ["pre-publish-recheck", 640],
      ]);
      expect(res.trendMomentum).toHaveLength(1);
      expect(res.trendMomentum[0]?.points.map((p) => p.value)).toEqual([1000, 2000, 3000, 4000]);
    } finally {
      await db
        .delete(schema.trendSeries)
        .where(eq(schema.trendSeries.normalizedTerm, "fc-test storm warning"));
      await db
        .delete(schema.trends)
        .where(eq(schema.trends.normalizedTerm, "fc-test storm warning"));
    }
  });

  it("puts each post's latest day-7 range, and what it rests on, in the posts list", async () => {
    const res = await app.request("/api/posts?limit=100", { headers: { cookie } });
    const { posts } = postsResponse.parse(await res.json());
    const byId = new Map(posts.map((p) => [p.id, p.forecast]));
    expect(byId.get(ids.new ?? "")).toBeNull();
    expect(byId.get(ids.sched ?? "")).toEqual({
      p10: 400,
      p50: 800,
      p90: 1600,
      metric: "impressions",
      method: expect.stringMatching(/^(lightgbm|channel-baseline|service-prior)$/),
    });
    expect(byId.get(ids.sent ?? "")?.p50).toBe(2400); // latest, not the pre-send one
  });

  it("lists the user's own forecasts without letting them replace the default", async () => {
    const [owner] = await db.select().from(schema.user).where(eq(schema.user.email, OWNER.email));
    await db.insert(schema.forecasts).values({
      postId: ids.sched ?? "",
      userId: owner?.id ?? "",
      contentHash: "s2",
      reason: "user",
      requestedBy: "user",
      horizonDays: 14,
      sources: ["google_trends"],
      modelVersion: "baseline-v1",
      method: "channel-baseline",
      targetMetric: "impressions",
      days: Array.from({ length: 15 }, (_, day) => ({ day, p10: day, p50: day * 2, p90: day * 3 })),
      drivers: [],
      explanation: "",
      topics: [],
      llmMode: "offline",
    });
    const res = postForecastResponse.parse((await forecastOf("sched")).body);
    expect(res.forecasts.map((f) => [f.requestedBy, f.horizonDays])).toEqual([
      ["user", 14],
      ["system", 7],
    ]);
    expect(res.forecasts[0]?.days).toHaveLength(15);
    expect(res.forecast?.requestedBy).toBe("system");
    expect(res.revisions).toHaveLength(1);
    // The list's day-7 range ignores it (a 14-day forecast's last day isn't day 7).
    const list = postsResponse.parse(
      await (await app.request("/api/posts?limit=100", { headers: { cookie } })).json(),
    );
    expect(list.posts.find((p) => p.id === ids.sched)?.forecast?.p50).toBe(800);
  });

  it("is scoped to the signed-in user", async () => {
    expect((await forecastOf("sent", otherCookie)).status).toBe(404);
    const res = await app.request(`/api/posts/${ids.sent}/forecast`);
    expect(res.status).toBe(401);
  });
});
