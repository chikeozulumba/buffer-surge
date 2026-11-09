import { z } from "zod";

/**
 * Compare: how a post would do riding one or more trends. The ML worker
 * scores the post against the chosen trends and against its own forecast
 * (see services/ml/surge_ml/compare.py).
 */

/** Trends in one comparison. */
export const COMPARE_MAX_TRENDS = 5;
/** Comparisons per user per day (live mode calls Jev for each trend). */
export const COMPARE_REQUESTS_PER_DAY = 40;

export const createComparisonRequest = z.object({
  postId: z.uuid(),
  trendIds: z
    .array(z.uuid())
    .min(1)
    .max(COMPARE_MAX_TRENDS)
    .refine((ids) => new Set(ids).size === ids.length, "each trend once"),
});
export type CreateComparisonRequest = z.infer<typeof createComparisonRequest>;

export const createComparisonResponse = z.object({
  status: z.literal("queued"),
  jobId: z.string(),
});

export const comparisonRequestStatus = z.object({
  state: z.enum(["queued", "running", "done", "skipped", "failed", "unknown"]),
  comparisonId: z.string().nullable(),
  message: z.string().nullable(),
});
export type ComparisonRequestStatus = z.infer<typeof comparisonRequestStatus>;

const range = z.object({ p10: z.number(), p50: z.number(), p90: z.number() });

/** One trend in a comparison: how close the post is to it, and its effect on its own. */
export const comparisonTrend = z.object({
  trendId: z.string(),
  term: z.string(),
  /** The trends table's source: "google_rss", "x", or a test source. */
  source: z.string(),
  country: z.string(),
  approxTraffic: z.number().nullable(),
  similarity: z.number(),
  /** 0–1: 0.5 at the match threshold, 1 at twice it (as in country trend fit). */
  fit: z.number().min(0).max(1),
  matched: z.boolean(),
  /** Change against the post's forecast if this were its only trend (+0.12 = 12% more). */
  lift: z.number(),
  p50: z.number(),
});
export type ComparisonTrend = z.infer<typeof comparisonTrend>;

export const MAX_COMPARISON_PREVIEW = 140;

export const comparison = z.object({
  id: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
  post: z.object({
    id: z.string(),
    /** The start of the post's text, for lists. */
    preview: z.string(),
    service: z.string(),
    channel: z.string(),
  }),
  targetMetric: z.string(),
  /** The post's current forecast (day 7), which the comparison is against. */
  base: range,
  /** All the chosen trends together. */
  combined: range.extend({
    lift: z.number(),
    fit: z.number().min(0).max(1),
    sensitive: z.boolean(),
    sensitiveReason: z.string().nullable(),
  }),
  /** Best fit first. */
  trends: z.array(comparisonTrend),
  /** "model": the channel's LightGBM model scored it; "typical": built-in trend effects. */
  basis: z.enum(["model", "typical"]),
  llmMode: z.enum(["live", "partial", "offline"]),
  /** Made for an earlier version of the post (it changed since). */
  stale: z.boolean(),
});
export type Comparison = z.infer<typeof comparison>;

export const comparisonResponse = z.object({ comparison });
export const comparisonsResponse = z.object({ comparisons: z.array(comparison) });
export type ComparisonsResponse = z.infer<typeof comparisonsResponse>;
