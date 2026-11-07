import { type Db, schema } from "@surge/db";
import { and, eq } from "drizzle-orm";

/**
 * After a Buffer sign-in writes the account row (first sign-in or a
 * reconnect): clear a "reconnect" state, which the new grant has fixed, and
 * sync now rather than at the next 15-minute tick. Never throws: signing in
 * must not fail because the queue is unreachable.
 */
export function onBufferConnected(
  db: Db,
  requestSync: (connectionId: string, jobId: string) => Promise<void>,
  now = () => new Date(),
) {
  return async (accountId: string) => {
    try {
      await db
        .update(schema.bufferSyncState)
        .set({ status: "pending", lastError: null, consecutiveFailures: 0 })
        .where(
          and(
            eq(schema.bufferSyncState.accountId, accountId),
            eq(schema.bufferSyncState.status, "reauth_required"),
          ),
        );
      // One per minute: a double sign-in doesn't queue two syncs.
      await requestSync(accountId, `signin-${accountId}-m${Math.floor(now().getTime() / 60_000)}`);
    } catch (err) {
      console.error("couldn't start a sync after Buffer sign-in", err);
    }
  };
}
