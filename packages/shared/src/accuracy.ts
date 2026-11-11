import { z } from "zod";
import { forecastMethod } from "./forecasts.ts";

/**
 * Forecast accuracy: each sent post's forecast (the last made before it went
 * out) against its day-7 result, and the totals across them.
 */

/** How far back sent posts count. */
export const ACCURACY_WINDOW_DAYS = 180;

export const accuracyPost = z.object({
  postId: z.string(),
  channel: z.string(),
  service: z.string(),
  preview: z.string(),
  sentAt: z.iso.datetime({ offset: true }),
  method: forecastMethod,
  metric: z.string(),
  p10: z.number(),
  p50: z.number(),
  p90: z.number(),
  actual: z.number(),
  /** (actual − P50) / P50: +0.2 = 20% more than forecast. */
  error: z.number(),
  verdict: z.enum(["below", "within", "above"]),
  /** "snapshot": day 7 recorded on the day; "settled": the latest total of an older post. */
  source: z.enum(["snapshot", "settled"]),
});
export type AccuracyPost = z.infer<typeof accuracyPost>;

const summary = z.object({
  posts: z.number().int(),
  /** Median of |error|: 0.25 = typically 25% off. Null with no posts. */
  medianError: z.number().nullable(),
  /** Median of error: above 0 means forecasts run low. */
  bias: z.number().nullable(),
  /** Share of results inside P10–P90 (aim: about 80%). */
  insideRange: z.number().nullable(),
});
export type AccuracySummary = z.infer<typeof summary>;

/** How well alert scores anticipated trends (docs/specs/alerts.md §6.4). */
export const alertAccuracy = z.object({
  /** Checks in the window, and those that scored ALERT_ACCURACY_THRESHOLD or more. */
  checks: z.number().int(),
  flagged: z.number().int(),
  /** Share of flagged checks with a keyword trending in the alert's countries within 6 h. */
  precision: z.number().nullable(),
  /** Keyword trend appearances while an alert watched, and those it flagged in time. */
  appearances: z.number().int(),
  caught: z.number().int(),
  recall: z.number().nullable(),
});
export type AlertAccuracy = z.infer<typeof alertAccuracy>;
export const ALERT_ACCURACY_THRESHOLD = 70;
export const ALERT_ACCURACY_DAYS = 30;

export const accuracyResponse = z.object({
  overall: summary,
  byMethod: z.array(summary.extend({ method: forecastMethod })),
  /** Sent posts still inside their first week, with a forecast: counted once complete. */
  pending: z.number().int(),
  /** Sent posts with a result but no forecast made before they went out (not counted). */
  unforecast: z.number().int(),
  /** Newest first, up to 50. */
  recent: z.array(accuracyPost),
  /** Null until the user's alerts have run checks. */
  alerts: alertAccuracy.nullable().default(null),
});
export type AccuracyResponse = z.infer<typeof accuracyResponse>;

function median(xs: readonly number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] ?? null) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2;
}

/** The headline numbers for a set of compared posts. */
export function summarizeAccuracy(
  posts: readonly Pick<AccuracyPost, "error" | "verdict">[],
): AccuracySummary {
  return {
    posts: posts.length,
    medianError: median(posts.map((p) => Math.abs(p.error))),
    bias: median(posts.map((p) => p.error)),
    insideRange: posts.length
      ? posts.filter((p) => p.verdict === "within").length / posts.length
      : null,
  };
}
