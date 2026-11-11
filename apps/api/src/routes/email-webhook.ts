import { createHmac, timingSafeEqual } from "node:crypto";
import { type Db, schema } from "@surge/db";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.ts";

/** Resend signs webhooks the Svix way; reject anything older than this. */
const TOLERANCE_S = 5 * 60;

/** Verify a Svix signature: HMAC-SHA256 of `id.timestamp.body` with the base64 secret. */
export function verifySvix(
  secret: string,
  headers: { id: string | undefined; timestamp: string | undefined; signature: string | undefined },
  body: string,
  now = () => new Date(),
): boolean {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(now().getTime() / 1000 - ts) > TOLERANCE_S) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest();
  return signature.split(" ").some((part) => {
    const [version, value] = part.split(",");
    if (version !== "v1" || !value) return false;
    const given = Buffer.from(value, "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

const STATUS: Record<string, string> = {
  "email.delivered": "delivered",
  "email.bounced": "bounced",
  "email.complained": "bounced",
  "email.failed": "failed",
};

const event = z.object({
  type: z.string(),
  data: z.object({ email_id: z.string().min(1) }),
});

/**
 * POST /api/webhooks/email: delivery events from Resend for alert emails.
 * No session (Resend calls it); signed with EMAIL_WEBHOOK_SECRET.
 */
export function emailWebhookRoutes(db: Db, secret: string, now = () => new Date()) {
  const app = new Hono<AppEnv>();
  app.post("/webhooks/email", async (c) => {
    const body = await c.req.text();
    const ok = verifySvix(
      secret,
      {
        id: c.req.header("svix-id"),
        timestamp: c.req.header("svix-timestamp"),
        signature: c.req.header("svix-signature"),
      },
      body,
      now,
    );
    if (!ok) return c.json({ error: "invalid signature" }, 401);
    const parsed = event.safeParse(JSON.parse(body || "{}"));
    const status = parsed.success ? STATUS[parsed.data.type] : undefined;
    if (!parsed.success || !status) return c.json({ ok: true }); // other events: ignored
    const [row] = await db
      .update(schema.notifications)
      .set({ deliveryStatus: status })
      .where(eq(schema.notifications.providerId, parsed.data.data.email_id))
      .returning();
    if (row?.alertId) {
      await db.insert(schema.alertEvents).values({
        alertId: row.alertId,
        userId: row.userId,
        kind: status === "delivered" ? "notified" : "failed",
        data:
          status === "delivered"
            ? { action: "email", status: "email delivered" }
            : { action: "email", reason: `email ${status}` },
        at: now(),
      });
    }
    return c.json({ ok: true });
  });
  return app;
}
