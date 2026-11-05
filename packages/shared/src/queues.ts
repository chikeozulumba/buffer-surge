import { z } from "zod";

/** BullMQ queue names. Mirrored in services/ml/surge_ml/queues.py. */
export const QUEUES = {
  bufferSync: "buffer-sync",
  metricSnapshot: "metric-snapshot",
  trendsRss: "trends-rss",
  trendsKeyword: "trends-keyword",
  xTrends: "x-trends",
  forecast: "forecast",
  train: "train",
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export const bufferSyncPayload = z.object({
  connectionId: z.string().min(1),
  /** "Sync now" from the posts page: runs even when the cadence says it isn't due. */
  manual: z.boolean().optional(),
});

/** Manual syncs per connection are capped to one per window (Buffer's API budget). */
export const MANUAL_SYNC_WINDOW_MS = 2 * 60 * 1000;
export type BufferSyncPayload = z.infer<typeof bufferSyncPayload>;

export const metricSnapshotPayload = z.object({
  postId: z.string().min(1),
  day: z.number().int().min(0).max(7),
});
export type MetricSnapshotPayload = z.infer<typeof metricSnapshotPayload>;

export const trendsRssPayload = z.object({ country: z.string().length(2) });
export type TrendsRssPayload = z.infer<typeof trendsRssPayload>;

export const trendsKeywordPayload = z.object({
  term: z.string().min(1).max(200),
  country: z.string().length(2),
});
export type TrendsKeywordPayload = z.infer<typeof trendsKeywordPayload>;

export const forecastPayload = z.object({
  postId: z.string().min(1),
  reason: z.enum(["new", "changed", "pre-publish-recheck"]),
  /** For pre-publish re-checks: the due time it was queued for (stale if the post moved). */
  dueAt: z.iso.datetime({ offset: true }).optional(),
});

/** Pre-publish re-checks run this long before a scheduled post's due time. */
export const RECHECK_LEAD_MS = 30 * 60 * 1000;
export type ForecastPayload = z.infer<typeof forecastPayload>;

export const trainPayload = z.object({ triggeredBy: z.enum(["schedule", "manual"]) });
export type TrainPayload = z.infer<typeof trainPayload>;
