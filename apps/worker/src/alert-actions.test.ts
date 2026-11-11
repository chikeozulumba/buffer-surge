import { randomUUID } from "node:crypto";
import { schema } from "@surge/db";
import type { AlertActionPayload } from "@surge/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { quietUntil, runAlertAction, type SendEmail } from "./alert-actions.ts";
import { RESEND_URL, resendSender } from "./email.ts";
import { cleanup, createConnection, createTestDb } from "./test-utils.ts";

const { db, sql } = createTestDb();
afterAll(async () => {
  await cleanup(db);
  await sql.end();
});

// 14:00 in London on a weekday: outside default quiet hours.
const NOON = new Date("2026-11-11T14:00:00Z");
const NIGHT = new Date("2026-11-11T23:30:00Z");

async function setup({ dueInHours = 48 }: { dueInHours?: number } = {}) {
  const { userId } = await createConnection(db);
  await db.insert(schema.userPreferences).values({ userId, targetCountries: ["GB"] });
  const [channel] = await db
    .insert(schema.bufferChannels)
    .values({
      userId,
      bufferChannelId: randomUUID(),
      organizationId: "o",
      name: "studio",
      service: "instagram",
      timezone: "Europe/London",
    })
    .returning();
  const dueAt = new Date(NOON.getTime() + dueInHours * 3_600_000);
  const [post] = await db
    .insert(schema.posts)
    .values({
      userId,
      channelId: channel?.id ?? "",
      bufferPostId: randomUUID(),
      organizationId: "o",
      status: "scheduled",
      service: "instagram",
      text: "Autumn knitwear drops Friday",
      contentHash: "h",
      dueAt,
      bufferCreatedAt: NOON,
      bufferUpdatedAt: NOON,
    })
    .returning();
  await db.insert(schema.forecasts).values({
    postId: post?.id ?? "",
    userId,
    contentHash: "h",
    reason: "new",
    modelVersion: "baseline-v1",
    method: "service-prior",
    targetMetric: "impressions",
    days: [],
    drivers: [],
    explanation: "",
    topics: [],
    llmMode: "offline",
    bestSlots: [
      { at: new Date(NOON.getTime() + 3 * 3_600_000).toISOString(), lift: 0.12, basis: "typical" },
    ],
  });
  const [alert] = await db
    .insert(schema.alerts)
    .values({ userId, postId: post?.id ?? "", countries: ["GB"], sources: ["google"] })
    .returning();
  const [trigger] = await db
    .insert(schema.alertTriggers)
    .values({
      alertId: alert?.id ?? "",
      direction: "rising",
      threshold: 70,
      actions: ["email", "in_app", "suggest_time", "tie_in_caption", "hold_warning"],
    })
    .returning();
  const payload = (action: AlertActionPayload["action"], at = NOON): AlertActionPayload => ({
    alertId: alert?.id ?? "",
    triggerId: trigger?.id ?? "",
    checkedAt: at.toISOString(),
    action,
    score: 78,
    keyword: "autumn knitwear",
    trend: "autumn knitwear",
    country: "GB",
    sensitiveReason: null,
  });
  return { userId, postId: post?.id ?? "", alertId: alert?.id ?? "", payload };
}

const sent: Parameters<SendEmail>[0][] = [];
const captions: string[] = [];
const deps = (
  now = NOON,
  sendEmail: SendEmail | null = async (m) => {
    sent.push(m);
    return { id: `re_${sent.length}` };
  },
) => ({
  db,
  sendEmail,
  appUrl: "https://app.example",
  requestCaptions: async (postId: string) => {
    captions.push(postId);
  },
  now: () => now,
});

beforeEach(() => {
  sent.length = 0;
  captions.length = 0;
});

const notes = (userId: string, channel: string) =>
  db
    .select()
    .from(schema.notifications)
    .where(and(eq(schema.notifications.userId, userId), eq(schema.notifications.channel, channel)));

describe("quiet hours", () => {
  it("knows when they end, across midnight and in the channel's timezone", () => {
    const hours = { start: 22, end: 7 };
    expect(quietUntil(NOON, "Europe/London", hours)).toBeNull();
    expect(quietUntil(NIGHT, "Europe/London", hours)?.toISOString()).toBe(
      "2026-11-12T07:00:00.000Z",
    );
    // 23:30 UTC is 00:30 in Lagos (UTC+1): quiet until 07:00 there.
    expect(quietUntil(NIGHT, "Africa/Lagos", hours)?.toISOString()).toBe(
      "2026-11-12T06:00:00.000Z",
    );
    expect(quietUntil(NIGHT, "Europe/London", { start: 9, end: 9 })).toBeNull();
  });
});

describe("alert actions", () => {
  it("shows an in-app note once, with the post's due time and a better slot", async () => {
    const { userId, alertId, payload } = await setup();
    expect(await runAlertAction(deps(), payload("in_app"))).toEqual({
      status: "done",
      detail: "in-app",
    });
    await runAlertAction(deps(), payload("in_app")); // a retry adds nothing
    const [note, ...rest] = await notes(userId, "in_app");
    expect(rest).toEqual([]);
    expect(note?.title).toBe("“autumn knitwear” is trending in United Kingdom");
    expect(note?.body).toContain("Alert score 78 of 99");
    expect(note?.body).toContain("Consider posting it now");
    expect(note?.body).toContain("A good time inside the trend");
    expect(note?.link).toMatch(/^\/posts\/[0-9a-f-]{36}\?tab=alerts$/);
    const events = await db
      .select()
      .from(schema.alertEvents)
      .where(eq(schema.alertEvents.alertId, alertId));
    expect(events.map((e) => [e.kind, e.data])).toEqual([
      ["notified", { action: "in_app", status: "shown in Forecast" }],
    ]);
  });

  it("emails through the provider, once", async () => {
    const { userId, payload } = await setup();
    expect(await runAlertAction(deps(), payload("email"))).toEqual({
      status: "done",
      detail: "email sent",
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.subject).toBe("“autumn knitwear” is trending in United Kingdom");
    expect(sent[0]?.html).toContain("Open in Buffer");
    expect(sent[0]?.text).toContain("https://app.example/posts/");
    expect(await runAlertAction(deps(), payload("email"))).toEqual({
      status: "skipped",
      reason: "already sent",
    });
    expect(sent).toHaveLength(1);
    const [row] = await notes(userId, "email");
    expect(row).toMatchObject({ deliveryStatus: "sent", providerId: "re_1" });
  });

  it("waits out quiet hours unless the post is due within two hours", async () => {
    const later = await setup();
    const r = await runAlertAction(deps(NIGHT), later.payload("email", NIGHT));
    expect(r).toEqual({ status: "deferred", until: new Date("2026-11-12T07:00:00Z") });
    expect(sent).toEqual([]);
    const soon = await setup({ dueInHours: 11 }); // due 01:00, 90 minutes after NIGHT
    expect((await runAlertAction(deps(NIGHT), soon.payload("email", NIGHT))).status).toBe("done");
  });

  it("respects the email setting, a missing provider and the daily cap", async () => {
    const off = await setup();
    await db
      .update(schema.userPreferences)
      .set({ alertEmails: false })
      .where(eq(schema.userPreferences.userId, off.userId));
    expect(await runAlertAction(deps(), off.payload("email"))).toEqual({
      status: "skipped",
      reason: "off",
    });
    const noProvider = await setup();
    expect(await runAlertAction(deps(NOON, null), noProvider.payload("email"))).toEqual({
      status: "skipped",
      reason: "no provider",
    });
    const capped = await setup();
    await db.insert(schema.notifications).values(
      Array.from({ length: 20 }, () => ({
        userId: capped.userId,
        channel: "email",
        title: "t",
        body: "b",
        deliveryStatus: "sent",
        createdAt: new Date(NOON.getTime() - 3_600_000),
      })),
    );
    expect(await runAlertAction(deps(), capped.payload("email"))).toEqual({
      status: "skipped",
      reason: "daily limit",
    });
  });

  it("suggests a time, asks for tie-in captions and warns to hold", async () => {
    const { userId, postId, payload } = await setup();
    expect((await runAlertAction(deps(), payload("suggest_time"))).status).toBe("done");
    expect((await runAlertAction(deps(), payload("tie_in_caption"))).status).toBe("done");
    expect(captions).toEqual([postId]);
    const hold = { ...payload("hold_warning"), sensitiveReason: "Touches a disaster in the news" };
    expect((await runAlertAction(deps(), hold)).status).toBe("done");
    const inApp = await notes(userId, "in_app");
    expect(inApp.map((n) => n.title)).toContain("Consider holding this post");
    expect(inApp.find((n) => n.title === "Consider holding this post")?.body).toContain(
      "Touches a disaster in the news in United Kingdom",
    );
    // The hold warning also emails, since the trigger has email on.
    expect(sent.map((m) => m.subject)).toEqual(["Consider holding this post"]);
  });
});

describe("resendSender", () => {
  it("posts the message and returns Resend's id", async () => {
    const calls: { url: string; body: string; auth: string | null }[] = [];
    const send = resendSender("re_key", "Forecast <a@b.c>", async (url, init) => {
      calls.push({
        url: String(url),
        body: String(init?.body),
        auth: new Headers(init?.headers).get("authorization"),
      });
      return Response.json({ id: "email_123" });
    });
    expect(await send({ to: "x@y.z", subject: "s", text: "t", html: "<p>h</p>" })).toEqual({
      id: "email_123",
    });
    expect(calls[0]).toMatchObject({ url: RESEND_URL, auth: "Bearer re_key" });
    expect(JSON.parse(calls[0]?.body ?? "{}")).toMatchObject({
      from: "Forecast <a@b.c>",
      to: ["x@y.z"],
    });
    const failing = resendSender("k", "f", async () =>
      Response.json({ message: "bad from" }, { status: 422 }),
    );
    await expect(failing({ to: "x", subject: "s", text: "t", html: "h" })).rejects.toThrow(
      "Resend 422: bad from",
    );
  });
});
