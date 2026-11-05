import { type Db, schema } from "@surge/db";
import { MANUAL_SYNC_WINDOW_MS } from "@surge/shared";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import type { AppEnv } from "../app.ts";

/** Queue a manual buffer-sync; the job id dedupes repeats within one window. */
export type RequestSync = (connectionId: string, jobId: string) => Promise<void>;

export function syncRoutes(db: Db, requestSync: RequestSync, now = () => new Date()) {
  const app = new Hono<AppEnv>();

  // "Sync now": read the user's Buffer posts straight away rather than at the next tick.
  app.post("/sync", async (c) => {
    const [connection] = await db
      .select({ id: schema.account.id })
      .from(schema.account)
      .where(
        and(eq(schema.account.userId, c.var.user.id), eq(schema.account.providerId, "buffer")),
      );
    if (!connection) return c.json({ error: "no Buffer connection" }, 404);
    const [state] = await db
      .select({ status: schema.bufferSyncState.status })
      .from(schema.bufferSyncState)
      .where(eq(schema.bufferSyncState.accountId, connection.id));
    if (state?.status === "reauth_required") {
      return c.json({ error: "reconnect Buffer first" }, 409);
    }
    // One manual sync per connection per window: clicks inside it join the queued one.
    const window = Math.floor(now().getTime() / MANUAL_SYNC_WINDOW_MS);
    await requestSync(connection.id, `manual-${connection.id}-w${window}`);
    return c.json({ status: "queued" }, 202);
  });

  return app;
}
