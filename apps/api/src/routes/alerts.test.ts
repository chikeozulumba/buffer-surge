import { schema } from "@surge/db";
import {
  ALERT_MAX_ACTIVE_PER_USER,
  type AlertInput,
  alertChecksResponse,
  alertEventsResponse,
  alertResponse,
  alertSuggestionsResponse,
  alertsResponse,
  notificationsResponse,
  postsResponse,
  preferencesResponse,
} from "@surge/shared";
import { eq, inArray } from "drizzle-orm";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUFFER_ACCOUNT, bufferHandlers } from "../fixtures/buffer.ts";
import { createTestApp, signIn } from "../test-utils.ts";

const OWNER = { ...BUFFER_ACCOUNT, id: "buf_alert_owner", email: "owner@alerts-test.surge.dev" };
const OTHER = { ...BUFFER_ACCOUNT, id: "buf_alert_other", email: "other@alerts-test.surge.dev" };
const DAY = 86_400_000;
const server = setupServer();
const checks: string[] = [];
const { app, db, sql } = createTestApp({
  requestAlertCheck: async (id) => {
    checks.push(id);
  },
});
let cookie = "";
let otherCookie = "";
let userId = "";
let channelId = "";
const ids = { scheduled: "", sent: "", spare: [] as string[] };

const INPUT: AlertInput = {
  keywords: [
    { keyword: "autumn knitwear", origin: "topic" },
    { keyword: "cosy", origin: "hashtag" },
  ],
  intervalMinutes: 30,
  countries: ["GB"],
  sources: ["google", "x", "search", "news"],
  endsAt: null,
  triggers: [
    {
      direction: "rising",
      threshold: 70,
      consecutive: 2,
      repeatAfterMinutes: null,
      actions: ["email", "in_app"],
    },
  ],
};

beforeAll(async () => {
  server.listen({ onUnhandledRequest: "error" });
  const record = { tokenRequests: [], graphql: [] };
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email, OTHER.email]));
  await db.delete(schema.trends).where(eq(schema.trends.source, "alerts-test"));
  server.resetHandlers(...bufferHandlers(record, OWNER));
  cookie = (await signIn(app)).header();
  server.resetHandlers(...bufferHandlers(record, OTHER));
  otherCookie = (await signIn(app)).header();
  const [u] = await db.select().from(schema.user).where(eq(schema.user.email, OWNER.email));
  userId = u?.id ?? "";
  await db.insert(schema.userPreferences).values({ userId, targetCountries: ["GB"] });
  const [ch] = await db
    .insert(schema.bufferChannels)
    .values({
      userId,
      bufferChannelId: "ch_alert",
      organizationId: "o",
      name: "studio",
      service: "instagram",
    })
    .returning();
  channelId = ch?.id ?? "";
  const post = async (key: string, status: string, dueAt: Date | null, text: string) => {
    const [p] = await db
      .insert(schema.posts)
      .values({
        userId,
        channelId,
        bufferPostId: key,
        organizationId: "o",
        status,
        service: "instagram",
        text,
        contentHash: key,
        dueAt,
        sentAt: status === "sent" ? dueAt : null,
        bufferCreatedAt: new Date(),
        bufferUpdatedAt: new Date(),
      })
      .returning();
    return p?.id ?? "";
  };
  const soon = new Date(Date.now() + 2 * DAY);
  ids.scheduled = await post(
    "a1",
    "scheduled",
    soon,
    "Autumn knitwear drops Friday. Cosy wool jumpers for cold mornings. #AutumnDrop #cosy",
  );
  ids.sent = await post("a2", "sent", new Date(Date.now() - DAY), "Sent already #autumn");
  for (let i = 0; i < ALERT_MAX_ACTIVE_PER_USER; i++) {
    ids.spare.push(await post(`s${i}`, "scheduled", soon, `Spare ${i}`));
  }
  await db.insert(schema.forecasts).values({
    postId: ids.scheduled,
    userId,
    contentHash: "a1",
    reason: "new",
    modelVersion: "baseline-v1",
    method: "service-prior",
    targetMetric: "impressions",
    days: Array.from({ length: 8 }, (_, day) => ({ day, p10: 300, p50: 900, p90: 2300 })),
    drivers: [],
    explanation: "",
    topics: ["autumn knitwear", "wool"],
    llmMode: "offline",
  });
  const at = new Date();
  await db.insert(schema.trends).values({
    source: "alerts-test",
    country: "GB",
    term: "Autumn Knitwear",
    normalizedTerm: "autumn knitwear",
    startedAt: at,
    firstSeenAt: at,
    lastSeenAt: at,
    expiresAt: new Date(at.getTime() + 3_600_000),
  });
});
afterAll(async () => {
  server.close();
  await db.delete(schema.user).where(inArray(schema.user.email, [OWNER.email, OTHER.email]));
  await db.delete(schema.trends).where(eq(schema.trends.source, "alerts-test"));
  await sql.end();
});

const req = (path: string, init: { method?: string; body?: unknown; c?: string } = {}) =>
  app.request(path, {
    method: init.method ?? "GET",
    headers: { cookie: init.c ?? cookie, "content-type": "application/json" },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });

describe("alerts", () => {
  let alertId = "";

  it("suggests hashtags, topics and phrases, marking ones already trending", async () => {
    const res = await req(`/api/posts/${ids.scheduled}/alert-suggestions`);
    const { suggestions } = alertSuggestionsResponse.parse(await res.json());
    const byKey = new Map(suggestions.map((s) => [s.keyword, s]));
    expect(byKey.get("autumn drop")).toMatchObject({ origin: "hashtag" });
    expect(byKey.get("cosy")).toMatchObject({ origin: "hashtag" });
    expect(byKey.get("autumn knitwear")).toMatchObject({ origin: "topic", trending: true });
    expect(byKey.get("wool")).toMatchObject({ origin: "topic", trending: false });
    expect(suggestions.some((s) => s.origin === "phrase")).toBe(true);
    // Each once, whatever the source.
    expect(new Set(suggestions.map((s) => s.keyword.toLowerCase())).size).toBe(suggestions.length);
  });

  it("creates an alert with ranked keywords and checks it straight away", async () => {
    const res = await req(`/api/posts/${ids.scheduled}/alert`, { method: "POST", body: INPUT });
    expect(res.status).toBe(201);
    const { alert } = alertResponse.parse(await res.json());
    alertId = alert?.id ?? "";
    expect(alert).toMatchObject({ status: "active", intervalMinutes: 30, lastScore: null });
    expect(alert?.keywords.map((k) => [k.rank, k.keyword])).toEqual([
      [1, "autumn knitwear"],
      [2, "cosy"],
    ]);
    expect(alert?.triggers[0]).toMatchObject({ threshold: 70, actions: ["email", "in_app"] });
    expect(checks).toContain(alertId);
    // One live alert per post.
    expect(
      (await req(`/api/posts/${ids.scheduled}/alert`, { method: "POST", body: INPUT })).status,
    ).toBe(409);
  });

  it("rejects bad input, sent posts and too many alerts", async () => {
    const ten = Array.from({ length: 10 }, (_, i) => ({ keyword: `kw ${i}`, origin: "user" }));
    const bad = await req(`/api/posts/${ids.spare[0]}/alert`, {
      method: "POST",
      body: { ...INPUT, keywords: ten },
    });
    expect(bad.status).toBe(400);
    const dupes = await req(`/api/posts/${ids.spare[0]}/alert`, {
      method: "POST",
      body: {
        ...INPUT,
        keywords: [INPUT.keywords[0], { keyword: "AUTUMN KNITWEAR", origin: "user" }],
      },
    });
    expect(dupes.status).toBe(400);
    expect(
      (
        await req(`/api/posts/${ids.spare[0]}/alert`, {
          method: "POST",
          body: { ...INPUT, intervalMinutes: 5 },
        })
      ).status,
    ).toBe(400);
    expect(
      (await req(`/api/posts/${ids.sent}/alert`, { method: "POST", body: INPUT })).status,
    ).toBe(409);
    expect(
      (
        await req(`/api/posts/${ids.scheduled}/alert`, {
          method: "POST",
          body: INPUT,
          c: otherCookie,
        })
      ).status,
    ).toBe(404);
    // The owner has 1; 9 more fit, the 11th doesn't.
    for (const id of ids.spare.slice(0, ALERT_MAX_ACTIVE_PER_USER - 1)) {
      expect((await req(`/api/posts/${id}/alert`, { method: "POST", body: INPUT })).status).toBe(
        201,
      );
    }
    const last = ids.spare.at(-1) ?? "";
    expect((await req(`/api/posts/${last}/alert`, { method: "POST", body: INPUT })).status).toBe(
      429,
    );
  });

  it("edits, pauses, resumes, and records each in the activity feed", async () => {
    const edited = await req(`/api/alerts/${alertId}`, {
      method: "PUT",
      body: { ...INPUT, keywords: [...INPUT.keywords].reverse(), intervalMinutes: 60 },
    });
    const { alert } = alertResponse.parse(await edited.json());
    expect(alert?.keywords.map((k) => k.keyword)).toEqual(["cosy", "autumn knitwear"]);
    expect(alert?.intervalMinutes).toBe(60);
    expect((await req(`/api/alerts/${alertId}/pause`, { method: "POST" })).status).toBe(200);
    expect((await req(`/api/alerts/${alertId}/pause`, { method: "POST" })).status).toBe(409);
    expect((await req(`/api/alerts/${alertId}/resume`, { method: "POST" })).status).toBe(200);
    const feed = alertEventsResponse.parse(
      await (await req(`/api/alerts/${alertId}/events`)).json(),
    );
    expect(feed.events.map((e) => e.kind)).toEqual(["resumed", "paused", "edited", "created"]);
    expect(feed.events[0]?.summary).toBe("Resumed");
    const changes = alertEventsResponse.parse(
      await (await req(`/api/alerts/${alertId}/events?kind=triggers`)).json(),
    );
    expect(changes.events).toEqual([]);
    expect((await req(`/api/alerts/${alertId}/events`, { c: otherCookie })).status).toBe(404);
  });

  it("serves the score series and the account list, and badges posts", async () => {
    const base = Date.now() - 3_600_000;
    await db.insert(schema.alertChecks).values(
      [41, 64, 78].map((score, i) => ({
        alertId,
        checkedAt: new Date(base + i * 1_800_000),
        score,
        breakdown: { keywords: [], sensitiveReason: null },
        sourcesUsed: ["google"],
      })),
    );
    await db
      .update(schema.alerts)
      .set({ lastScore: 78, lastCheckedAt: new Date() })
      .where(eq(schema.alerts.id, alertId));
    await db
      .update(schema.alertTriggers)
      .set({ lastFiredAt: new Date() })
      .where(eq(schema.alertTriggers.alertId, alertId));
    const series = alertChecksResponse.parse(
      await (await req(`/api/alerts/${alertId}/checks`)).json(),
    );
    expect(series.checks.map((c) => c.score)).toEqual([41, 64, 78]);

    const list = alertsResponse.parse(await (await req("/api/alerts")).json());
    const mine = list.alerts.find((a) => a.id === alertId);
    expect(mine?.summary).toMatchObject({ status: "active", score: 78, topKeyword: "cosy" });
    expect(mine?.summary.firedAt).not.toBeNull();

    const posts = postsResponse.parse(await (await req("/api/posts?limit=100")).json());
    expect(posts.posts.find((p) => p.id === ids.scheduled)?.alert).toMatchObject({ score: 78 });
    expect(posts.posts.find((p) => p.id === ids.sent)?.alert).toBeNull();
    const filtered = postsResponse.parse(await (await req("/api/posts?limit=100&alerts=1")).json());
    expect(filtered.posts.map((p) => p.id)).not.toContain(ids.sent);
    expect(filtered.posts.map((p) => p.id)).toContain(ids.scheduled);
  });

  it("lists in-app notifications and marks them read", async () => {
    await db.insert(schema.notifications).values({
      userId,
      alertId,
      channel: "in_app",
      title: "“cosy” is trending",
      body: "Score 78",
      link: `/posts/${ids.scheduled}?tab=alerts`,
      deliveryStatus: "delivered",
    });
    const first = notificationsResponse.parse(await (await req("/api/notifications")).json());
    expect(first.unread).toBe(1);
    expect((await req("/api/notifications/read", { method: "POST", body: {} })).status).toBe(204);
    const after = notificationsResponse.parse(await (await req("/api/notifications")).json());
    expect(after.unread).toBe(0);
    const theirs = notificationsResponse.parse(
      await (await req("/api/notifications", { c: otherCookie })).json(),
    );
    expect(theirs.notifications).toEqual([]);
  });

  it("saves notification settings", async () => {
    const res = await req("/api/preferences/notifications", {
      method: "PUT",
      body: { alertEmails: false, quietStart: 23, quietEnd: 6 },
    });
    expect(res.status).toBe(200);
    expect(preferencesResponse.parse(await res.json()).notifications).toEqual({
      alertEmails: false,
      quietStart: 23,
      quietEnd: 6,
    });
    const bad = await req("/api/preferences/notifications", {
      method: "PUT",
      body: { alertEmails: true, quietStart: 24, quietEnd: 6 },
    });
    expect(bad.status).toBe(400);
  });

  it("deletes an alert and its history", async () => {
    expect((await req(`/api/alerts/${alertId}`, { method: "DELETE" })).status).toBe(204);
    const left = await db
      .select()
      .from(schema.alertChecks)
      .where(eq(schema.alertChecks.alertId, alertId));
    expect(left).toEqual([]);
    const { alert } = alertResponse.parse(
      await (await req(`/api/posts/${ids.scheduled}/alert`)).json(),
    );
    expect(alert).toBeNull();
  });
});
