import { type Db, schema } from "@surge/db";
import { MANUAL_SYNC_WINDOW_MS, MANUAL_SYNCS_PER_DAY } from "@surge/shared";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import type { AppEnv } from "../app.ts";

/** Queue a manual buffer-sync; the job id dedupes repeats within one window. */
export type RequestSync = (connectionId: string, jobId: string) => Promise<void>;

/**
 * Count a manual-sync window against the connection's daily cap. Returns
 * false when the cap is reached; a window already counted today is free.
 */
export type ClaimManualSync = (
  connectionId: string,
  day: number,
  window: number,
  cap: number,
) => Promise<boolean>;

/** In-process ledger (tests, and the default when no Redis is wired). */
export function memoryManualSyncLedger(): ClaimManualSync {
  const days = new Map<string, Set<number>>();
  return async (connectionId, day, window, cap) => {
    const key = `${connectionId}:${day}`;
    const windows = days.get(key) ?? new Set<number>();
    if (windows.has(window)) return true;
    if (windows.size >= cap) return false;
    windows.add(window);
    days.set(key, windows);
    return true;
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function syncRoutes(
  db: Db,
  requestSync: RequestSync,
  claimManualSync: ClaimManualSync = memoryManualSyncLedger(),
  now = () => new Date(),
) {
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
    const at = now().getTime();
    const window = Math.floor(at / MANUAL_SYNC_WINDOW_MS);
    // Every connection shares one Buffer budget, so manual syncs are capped per day too.
    const day = Math.floor(at / DAY_MS);
    if (!(await claimManualSync(connection.id, day, window, MANUAL_SYNCS_PER_DAY))) {
      return c.json(
        {
          error: `You've synced ${MANUAL_SYNCS_PER_DAY} times today. Forecast keeps syncing on its own.`,
        },
        429,
      );
    }
    await requestSync(connection.id, `manual-${connection.id}-w${window}`);
    return c.json({ status: "queued" }, 202);
  });

  return app;
}
