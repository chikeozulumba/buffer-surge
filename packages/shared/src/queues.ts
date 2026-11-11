import { z } from "zod";
import { countryContext } from "./country-analysis.ts";

/** BullMQ queue names. Mirrored in services/ml/surge_ml/queues.py. */
export const QUEUES = {
  bufferSync: "buffer-sync",
  metricSnapshot: "metric-snapshot",
  trendsRss: "trends-rss",
  trendsKeyword: "trends-keyword",
  xTrends: "x-trends",
  socialTrends: "social-trends",
  forecast: "forecast",
  train: "train",
  dbBackup: "db-backup",
  countryContext: "country-context",
  audienceSync: "audience-sync",
  benchmarks: "benchmarks",
  alertCheck: "alert-check",
  alertAction: "alert-action",
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export const bufferSyncPayload = z.object({
  connectionId: z.string().min(1),
  /** "Sync now" from the posts page: runs even when the cadence says it isn't due. */
  manual: z.boolean().optional(),
  /** Times this job waited out a Buffer 429 (capped; see the worker). */
  rateLimitDeferrals: z.number().int().min(0).optional(),
});

/** Manual syncs per connection are capped to one per window (Buffer's API budget). */
export const MANUAL_SYNC_WINDOW_MS = 2 * 60 * 1000;
/** ...and to this many windows per UTC day, since every connection shares one budget. */
export const MANUAL_SYNCS_PER_DAY = 12;
export type BufferSyncPayload = z.infer<typeof bufferSyncPayload>;

export const metricSnapshotPayload = z.object({
  postId: z.string().min(1),
  day: z.number().int().min(0).max(7),
});
export type MetricSnapshotPayload = z.infer<typeof metricSnapshotPayload>;

export const trendsRssPayload = z.object({ country: z.string().length(2) });
export type TrendsRssPayload = z.infer<typeof trendsRssPayload>;

/** Free "attention" sources polled per country into the trends table (see SOCIAL_TREND_SOURCES). */
export const socialTrendSource = z.enum(["wikipedia", "mastodon", "youtube"]);
export type SocialTrendSource = z.infer<typeof socialTrendSource>;
export const socialTrendsPayload = z.object({
  source: socialTrendSource,
  country: z.string().length(2),
});
export type SocialTrendsPayload = z.infer<typeof socialTrendsPayload>;

export const trendsKeywordPayload = z.object({
  term: z.string().min(1).max(200),
  country: z.string().length(2),
});
export type TrendsKeywordPayload = z.infer<typeof trendsKeywordPayload>;

export const forecastPayload = z.object({
  postId: z.string().min(1),
  /**
   * "captions": suggest caption rewrites for the post and score them (no forecast row).
   * "country": analyse the post for one country (`country`, `context`).
   * "compare": score the post against chosen trends (`trendIds`; no forecast row).
   */
  reason: z.enum([
    "new",
    "changed",
    "pre-publish-recheck",
    "user",
    "captions",
    "country",
    "compare",
  ]),
  /** For comparisons: the trends to score the post against. */
  trendIds: z.array(z.uuid()).min(1).max(5).optional(),
  /** For country analyses: the ISO 3166-1 alpha-2 code. */
  country: z.string().length(2).optional(),
  /** For country analyses: the public facts and local time the API worked out. */
  context: countryContext.optional(),
  /** For pre-publish re-checks: the due time it was queued for (stale if the post moved). */
  dueAt: z.iso.datetime({ offset: true }).optional(),
  /** For pre-publish re-checks: the lead it was queued with (stale if the user changed it). */
  leadMinutes: z.number().int().positive().optional(),
  /** For forecasts the user asks for: the timeline and the sources to use. */
  horizonDays: z.number().int().min(1).max(30).optional(),
  sources: z.array(z.enum(["google_trends", "channel_history", "x"])).optional(),
});

/** Pre-publish re-checks run this long before a scheduled post's due time. */
export const RECHECK_LEAD_MS = 30 * 60 * 1000;
export type ForecastPayload = z.infer<typeof forecastPayload>;

export const trainPayload = z.object({ triggeredBy: z.enum(["schedule", "manual"]) });
export type TrainPayload = z.infer<typeof trainPayload>;

/** Country context jobs: public holidays (Nager.Date) and news (GDELT) for one country. */
export const countryContextPayload = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("holidays"), country: z.string().length(2) }),
  z.object({
    kind: z.literal("news"),
    country: z.string().length(2),
    category: z.enum(["politics", "crisis"]),
  }),
]);
export type CountryContextPayload = z.infer<typeof countryContextPayload>;
/** Holidays change rarely: refreshed weekly. */
export const HOLIDAYS_REFRESH_EVERY_MS = 7 * 24 * 3600 * 1000;
/** News per country and category, every 3 hours. */
export const NEWS_REFRESH_EVERY_MS = 3 * 3600 * 1000;
/** News kept this long, and shown when seen within NEWS_SHOWN_MS. */
export const NEWS_KEEP_MS = 7 * 24 * 3600 * 1000;
export const NEWS_SHOWN_MS = 48 * 3600 * 1000;
