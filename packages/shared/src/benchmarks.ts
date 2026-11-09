import { z } from "zod";

/**
 * Anonymised benchmarks: how similar sent posts did, pooled from users who
 * opted in. A group is shown only with at least BENCHMARK_MIN_ACCOUNTS
 * distinct accounts, and each account adds at most BENCHMARK_MAX_POSTS posts
 * to the pool, so no single account can be read from or dominate a figure.
 */
export const BENCHMARK_MIN_ACCOUNTS = 20;
export const BENCHMARK_MAX_POSTS = 50;
/** Sent posts from this far back count. */
export const BENCHMARK_WINDOW_MS = 180 * 24 * 3600 * 1000;
/** The nightly rebuild runs at this UTC time. */
export const BENCHMARKS_CRON = "0 4 * * *";

export const CONTENT_TYPES = ["video", "image", "link", "text"] as const;
export type ContentType = (typeof CONTENT_TYPES)[number];
export const DAYPARTS = ["morning", "afternoon", "evening", "night"] as const;
export type Daypart = (typeof DAYPARTS)[number];

/** Video beats image beats link beats plain text. */
export function contentType(mimeTypes: readonly string[], text: string): ContentType {
  if (mimeTypes.some((m) => m.startsWith("video"))) return "video";
  if (mimeTypes.some((m) => m.startsWith("image"))) return "image";
  if (/https?:\/\/\S+/i.test(text)) return "link";
  return "text";
}

/** Morning 05–11, afternoon 12–16, evening 17–21, night 22–04, in the channel's time zone. */
export function daypart(at: Date, timeZone: string | null): Daypart {
  let hour: number;
  try {
    hour = Number(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: timeZone ?? "UTC",
        hour: "2-digit",
        hourCycle: "h23",
      }).format(at),
    );
  } catch {
    hour = at.getUTCHours();
  }
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 17) return "afternoon";
  if (hour >= 17 && hour < 22) return "evening";
  return "night";
}

/** Linear-interpolated percentile (0–1) of sorted values. */
export function percentile(sorted: readonly number[], q: number): number {
  if (!sorted.length) return Number.NaN;
  const i = (sorted.length - 1) * q;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  const a = sorted[lo] ?? 0;
  const b = sorted[hi] ?? a;
  return a + (b - a) * (i - lo);
}

export const benchmarkSettings = z.object({ share: z.boolean() });

export const benchmarkResponse = z.object({
  /** Whether this user's results are in the pool (their switch in Settings). */
  sharing: z.boolean(),
  benchmark: z
    .object({
      service: z.string(),
      metric: z.string(),
      contentType: z.enum([...CONTENT_TYPES, "any"]),
      daypart: z.enum([...DAYPARTS, "any"]),
      accounts: z.number().int(),
      posts: z.number().int(),
      p25: z.number(),
      p50: z.number(),
      p75: z.number(),
      computedAt: z.iso.datetime({ offset: true }),
      /** This post's day-7 forecast against the group: under the middle half, in it, or over. */
      position: z.enum(["below", "typical", "above"]).nullable(),
    })
    .nullable(),
});
export type BenchmarkResponse = z.infer<typeof benchmarkResponse>;
