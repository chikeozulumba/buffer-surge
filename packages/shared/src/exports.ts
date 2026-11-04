import { z } from "zod";
import { postStatusGroup } from "./posts.ts";

/** Longest range one export covers, and the most posts it holds. */
export const EXPORT_MAX_DAYS = 366;
export const EXPORT_MAX_ROWS = 5000;
export const EXPORT_DEFAULT_DAYS = 30;
/** The default range also covers scheduled posts due this far ahead. */
export const EXPORT_DEFAULT_AHEAD_DAYS = 14;

const DAY_MS = 86_400_000;

/**
 * Exports cover posts whose time (sent, else due, else created) falls on
 * `from`…`to` inclusive, in UTC. By default, the last 30 days and the next 14
 * (so scheduled posts are included).
 */
export const exportsQuery = z
  .object({
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    channelId: z.uuid().optional(),
    status: postStatusGroup.optional(),
  })
  .transform((q, ctx) => {
    const today = startOfUtcDay(new Date());
    const to = q.to
      ? new Date(`${q.to}T00:00:00Z`)
      : new Date(today.getTime() + EXPORT_DEFAULT_AHEAD_DAYS * DAY_MS);
    const from = q.from
      ? new Date(`${q.from}T00:00:00Z`)
      : new Date(today.getTime() - (EXPORT_DEFAULT_DAYS - 1) * DAY_MS);
    const days = (to.getTime() - from.getTime()) / DAY_MS + 1;
    if (days < 1) ctx.addIssue({ code: "custom", message: "from must be on or before to" });
    if (days > EXPORT_MAX_DAYS) {
      ctx.addIssue({ code: "custom", message: `at most ${EXPORT_MAX_DAYS} days per export` });
    }
    return {
      from,
      /** Exclusive end: the day after `to`. */
      until: new Date(to.getTime() + DAY_MS),
      channelId: q.channelId,
      status: q.status,
    };
  });
export type ExportsQuery = z.input<typeof exportsQuery>;

function startOfUtcDay(d: Date) {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export const isoDay = (d: Date) => d.toISOString().slice(0, 10);
