import { randomBytes } from "node:crypto";
import { type Db, schema } from "@surge/db";
import { parseSignedRequest } from "@surge/sources";
import { and, eq, or } from "drizzle-orm";
import { Hono } from "hono";
import type { AppEnv } from "../app.ts";

/**
 * Meta's callbacks for the Instagram app (no Forecast session: Meta calls
 * them). Both carry a `signed_request` signed with the Instagram app secret.
 *
 * - Deauthorize: the user removed Forecast in Instagram. Their connection
 *   and its audience snapshot are deleted.
 * - Data deletion: the user asked Meta for their data to be deleted. Same
 *   deletion, plus a confirmation code and a status page, as Meta requires.
 *   https://developers.facebook.com/docs/development/create-an-app/app-dashboard/data-deletion-callback
 */
export function metaCallbackRoutes(
  db: Db,
  {
    appSecret,
    baseUrl,
    now = () => new Date(),
  }: { appSecret: string; baseUrl: string; now?: () => Date },
) {
  const app = new Hono<AppEnv>();
  const origin = baseUrl.replace(/\/$/, "");

  /** The Instagram user a callback names, or null when the signature doesn't verify. */
  async function signedUser(c: { req: { parseBody: () => Promise<Record<string, unknown>> } }) {
    const body = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
    const signed = body.signed_request;
    return typeof signed === "string" ? parseSignedRequest(signed, appSecret) : null;
  }

  /** Delete the Instagram connections (and, by cascade, audiences) for this Instagram user. */
  async function forget(userId: string) {
    const c = schema.audienceConnections;
    const gone = await db
      .delete(c)
      .where(
        and(eq(c.platform, "instagram"), or(eq(c.externalId, userId), eq(c.scopedUserId, userId))),
      )
      .returning({ id: c.id });
    return gone.length;
  }

  app.post("/integrations/instagram/deauthorize", async (c) => {
    const user = await signedUser(c);
    if (!user) return c.json({ error: "invalid signed_request" }, 400);
    const removed = await forget(user.userId);
    console.log(`instagram deauthorize: removed ${removed} connection(s)`);
    return c.json({ ok: true });
  });

  app.post("/integrations/instagram/data-deletion", async (c) => {
    const user = await signedUser(c);
    if (!user) return c.json({ error: "invalid signed_request" }, 400);
    const removed = await forget(user.userId);
    const code = randomBytes(12).toString("base64url");
    await db
      .insert(schema.dataDeletionRequests)
      .values({ code, platform: "instagram", removed, requestedAt: now() });
    console.log(`instagram data deletion ${code}: removed ${removed} connection(s)`);
    return c.json({
      url: `${origin}/api/integrations/instagram/data-deletion/${code}`,
      confirmation_code: code,
    });
  });

  // The page Meta links the user to: what was deleted, and when.
  app.get("/integrations/instagram/data-deletion/:code", async (c) => {
    const code = c.req.param("code");
    const [row] = /^[A-Za-z0-9_-]{8,64}$/.test(code)
      ? await db
          .select()
          .from(schema.dataDeletionRequests)
          .where(eq(schema.dataDeletionRequests.code, code))
      : [];
    const when = row?.requestedAt.toUTCString();
    const message = row
      ? `Your Instagram data was deleted from Forecast on ${when}: the connection to your account and the audience figures read from it. Forecast keeps nothing else from Instagram.`
      : "There's no deletion request with this code. Check the link, or contact Forecast.";
    return c.html(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Data deletion · forecast</title><style>body{font-family:system-ui,sans-serif;max-width:36rem;margin:4rem auto;padding:0 1rem;color:#0f172a;background:#f7fdfb;line-height:1.5}h1{font-size:1.4rem}code{background:#ede9fe;padding:.1rem .35rem;border-radius:.3rem}</style></head><body><h1>${row ? "Data deleted" : "Request not found"}</h1><p>${message}</p><p>Confirmation code: <code>${escapeHtml(code)}</code></p></body></html>`,
      row ? 200 : 404,
    );
  });

  return app;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
