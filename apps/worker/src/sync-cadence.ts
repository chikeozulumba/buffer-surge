import { type Db, schema } from "@surge/db";
import { POST_STATUS_GROUPS } from "@surge/shared";
import { and, between, eq, gte, inArray, isNull, or } from "drizzle-orm";
import type { BudgetLevel } from "./buffer-budget.ts";

/**
 * Buffer's app-client budget is small and shared (per 24 h: 500 + 25 per
 * user; per 30 days: 15,000 + 100 per user), so buffer-sync runs at two
 * speeds. The scheduler fires every 15 minutes; a tick syncs when the
 * connection is "hot" (a post due or sent within 3 hours, where a late edit
 * or the first metrics matter), and otherwise only once its last sync is an
 * hour old.
 *
 * Both speeds follow the budget Buffer reports (buffer-budget.ts): when it's
 * being spent faster than it refills ("tight"), hot connections sync hourly
 * and idle ones every 6 hours; when it's nearly out ("low"), only a
 * connection's first sync runs, manual ones included.
 */
export const HOT_WINDOW_MS = 3 * 60 * 60 * 1000;
export const IDLE_EVERY_MS = 60 * 60 * 1000;
export const TIGHT_HOT_EVERY_MS = 60 * 60 * 1000;
export const TIGHT_IDLE_EVERY_MS = 6 * 60 * 60 * 1000;
/** Scheduler ticks drift by seconds; don't wait a whole extra tick for that. */
const TICK_SLACK_MS = 2 * 60 * 1000;

export type SyncDecision = {
  due: boolean;
  reason: "never" | "manual" | "retry" | "hot" | "hourly" | "idle" | "budget";
};

export async function syncDecision(
  db: Db,
  accountId: string,
  now: Date,
  { budget = "ok", manual = false }: { budget?: BudgetLevel; manual?: boolean } = {},
): Promise<SyncDecision> {
  const [state] = await db
    .select()
    .from(schema.bufferSyncState)
    .where(eq(schema.bufferSyncState.accountId, accountId));
  if (!state?.lastSucceededAt) return { due: true, reason: "never" };
  if (budget === "low") return { due: false, reason: "budget" };
  if (manual) return { due: true, reason: "manual" };
  // Failed last time: let it run (BullMQ's backoff already spaces retries out).
  if (state.status === "error") return { due: true, reason: "retry" };

  const tight = budget === "tight";
  const since = now.getTime() - state.lastSucceededAt.getTime();
  if (since >= (tight ? TIGHT_IDLE_EVERY_MS : IDLE_EVERY_MS) - TICK_SLACK_MS) {
    return { due: true, reason: "hourly" };
  }
  if (tight && since < TIGHT_HOT_EVERY_MS - TICK_SLACK_MS) return { due: false, reason: "idle" };

  const p = schema.posts;
  const from = new Date(now.getTime() - HOT_WINDOW_MS);
  const to = new Date(now.getTime() + HOT_WINDOW_MS);
  const [hot] = await db
    .select({ id: p.id })
    .from(p)
    .where(
      and(
        eq(p.userId, state.userId),
        isNull(p.deletedAt),
        or(
          and(inArray(p.status, [...POST_STATUS_GROUPS.scheduled]), between(p.dueAt, from, to)),
          gte(p.sentAt, from),
        ),
      ),
    )
    .limit(1);
  return hot ? { due: true, reason: "hot" } : { due: false, reason: "idle" };
}
