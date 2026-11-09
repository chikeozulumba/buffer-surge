import { type Db, schema } from "@surge/db";
import { deleteAccountRequest } from "@surge/shared";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import type { AppEnv } from "../app.ts";
import type { Auth } from "../auth.ts";
import { revokeAudience } from "./integrations.ts";

/**
 * DELETE /api/account: the user deletes their Forecast account.
 *
 * Connected Google grants are revoked (best effort), then the user row is
 * deleted. Every table holding the user's data references it with ON DELETE
 * CASCADE: sessions, the Buffer account and its tokens, channels, posts,
 * metrics, forecasts, captions, country analyses, preferences and audience
 * connections. The worker's schedules follow the database and drop the user's
 * at their next reconcile. Benchmarks hold no per-user rows; the user's results
 * leave them at the next nightly rebuild. Finally the session cookies are cleared.
 */
export function accountRoutes(
  db: Db,
  { auth, fetch: f = fetch }: { auth: Auth; fetch?: typeof fetch },
) {
  const app = new Hono<AppEnv>();

  app.delete("/account", async (c) => {
    const body = deleteAccountRequest.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "type the confirmation phrase" }, 400);
    const userId = c.var.user.id;

    const { secret } = await auth.$context;
    const connections = await db
      .select({
        platform: schema.audienceConnections.platform,
        refreshToken: schema.audienceConnections.refreshToken,
      })
      .from(schema.audienceConnections)
      .where(eq(schema.audienceConnections.userId, userId));
    for (const row of connections) await revokeAudience(row, secret, f);

    await db.delete(schema.user).where(eq(schema.user.id, userId));
    console.log(`account deleted: ${userId}`);

    // The session row went with the user; this clears the browser's cookies.
    const signedOut = await auth.api.signOut({ headers: c.req.raw.headers, asResponse: true });
    for (const cookie of signedOut.headers.getSetCookie())
      c.header("Set-Cookie", cookie, { append: true });
    return c.body(null, 204);
  });

  return app;
}
