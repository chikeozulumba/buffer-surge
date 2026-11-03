import { z } from "zod";

/** BullMQ queue names. Mirrored in services/ml/pulse_ml/queues.py. */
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

export const bufferSyncPayload = z.object({ connectionId: z.string().min(1) });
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
});
export type ForecastPayload = z.infer<typeof forecastPayload>;

export const trainPayload = z.object({ triggeredBy: z.enum(["schedule", "manual"]) });
export type TrainPayload = z.infer<typeof trainPayload>;
