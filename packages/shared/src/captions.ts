import { z } from "zod";

/** Caption length limits per service (characters). Mirrored in services/ml/surge_ml/captions.py. */
export const CAPTION_LIMITS: Record<string, number> = {
  twitter: 280,
  threads: 500,
  linkedin: 3000,
  instagram: 2200,
  facebook: 63206,
  tiktok: 2200,
};
export const DEFAULT_CAPTION_LIMIT = 2200;
export const captionLimit = (service: string) => CAPTION_LIMITS[service] ?? DEFAULT_CAPTION_LIMIT;

/** Caption idea requests per user per day (live mode calls Haiku and Jev). */
export const CAPTION_REQUESTS_PER_DAY = 20;

export const captionVariant = z.object({
  text: z.string(),
  angle: z.string(),
  changes: z.array(z.string()),
  lift: z.number(),
  p10: z.number(),
  p50: z.number(),
  p90: z.number(),
  sensitive: z.boolean(),
  sensitiveReason: z.string().nullable(),
  trendFit: z.number().min(0).max(1),
});
export type CaptionVariant = z.infer<typeof captionVariant>;

export const captionSet = z.object({
  id: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
  targetMetric: z.string(),
  original: z.object({ p10: z.number(), p50: z.number(), p90: z.number() }),
  /** Best first. Empty when the caption already follows what Forecast knows works. */
  variants: z.array(captionVariant),
  basis: z.enum(["model", "typical"]),
  llmMode: z.enum(["live", "partial", "offline"]),
  /** Made for an earlier version of the post (it changed since). */
  stale: z.boolean(),
});
export type CaptionSet = z.infer<typeof captionSet>;

export const captionsResponse = z.object({ captions: captionSet.nullable() });
export type CaptionsResponse = z.infer<typeof captionsResponse>;

export const createCaptionsResponse = z.object({ status: z.literal("queued"), jobId: z.string() });

export const captionsRequestStatus = z.object({
  state: z.enum(["queued", "running", "done", "skipped", "failed", "unknown"]),
  captionsId: z.string().nullable(),
  message: z.string().nullable(),
});
export type CaptionsRequestStatus = z.infer<typeof captionsRequestStatus>;
