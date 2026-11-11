import { createHmac } from "node:crypto";
import { schema } from "@surge/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp } from "../test-utils.ts";
import { verifySvix } from "./email-webhook.ts";

const SECRET = `whsec_${Buffer.from("test-webhook-secret-32-bytes!!!!").toString("base64")}`;
const { app, db, sql } = createTestApp({ emailWebhookSecret: SECRET });
const EMAIL = "webhook@email-test.surge.dev";
let notificationId = "";

const sign = (id: string, ts: number, body: string, secret = SECRET) =>
  `v1,${createHmac("sha256", Buffer.from(secret.replace(/^whsec_/, ""), "base64"))
    .update(`${id}.${ts}.${body}`)
    .digest("base64")}`;

beforeAll(async () => {
  await db.delete(schema.user).where(eq(schema.user.email, EMAIL));
  await db.insert(schema.user).values({ id: "email-webhook-user", name: "W", email: EMAIL });
  const [n] = await db
    .insert(schema.notifications)
    .values({
      userId: "email-webhook-user",
      channel: "email",
      title: "t",
      body: "b",
      deliveryStatus: "sent",
      providerId: "email_abc",
    })
    .returning();
  notificationId = n?.id ?? "";
});
afterAll(async () => {
  await db.delete(schema.user).where(eq(schema.user.email, EMAIL));
  await sql.end();
});

const post = (body: string, headers: Record<string, string>) =>
  app.request("/api/webhooks/email", { method: "POST", headers, body });

describe("email delivery webhook", () => {
  it("verifies Svix signatures", () => {
    const now = new Date("2026-11-11T12:00:00Z");
    const ts = now.getTime() / 1000;
    const sig = sign("msg_1", ts, "{}");
    expect(
      verifySvix(SECRET, { id: "msg_1", timestamp: String(ts), signature: sig }, "{}", () => now),
    ).toBe(true);
    expect(
      verifySvix(
        SECRET,
        { id: "msg_1", timestamp: String(ts), signature: `v1,x ${sig}` },
        "{}",
        () => now,
      ),
    ).toBe(true);
    expect(
      verifySvix(SECRET, { id: "msg_2", timestamp: String(ts), signature: sig }, "{}", () => now),
    ).toBe(false);
    const old = new Date(now.getTime() + 10 * 60_000);
    expect(
      verifySvix(SECRET, { id: "msg_1", timestamp: String(ts), signature: sig }, "{}", () => old),
    ).toBe(false);
  });

  it("records delivery and rejects unsigned calls", async () => {
    const body = JSON.stringify({ type: "email.delivered", data: { email_id: "email_abc" } });
    const ts = Math.floor(Date.now() / 1000);
    const bad = await post(body, {
      "svix-id": "m",
      "svix-timestamp": String(ts),
      "svix-signature": "v1,nope",
    });
    expect(bad.status).toBe(401);
    const ok = await post(body, {
      "svix-id": "msg_9",
      "svix-timestamp": String(ts),
      "svix-signature": sign("msg_9", ts, body),
    });
    expect(ok.status).toBe(200);
    const [row] = await db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.id, notificationId));
    expect(row?.deliveryStatus).toBe("delivered");
  });
});
