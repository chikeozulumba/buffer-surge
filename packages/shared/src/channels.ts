import { z } from "zod";

// Channel breakdown: when Buffer sends one composed post to several channels
// it creates a post per channel. This compares those siblings' forecasts:
// each channel's share of the combined expected reach (the doughnut) and a
// rating of how the post should do on that channel against its usual.
//
// X trends are an input to every forecast that lists "x" in its sources, and
// they describe activity on X itself, so they flatter X channels in a
// cross-channel comparison. The comparison takes the X-sourced part of each
// forecast's trend lift out (see xNeutralP50); the raw split stays available.

/** How a channel's forecast compares with its usual post. */
export const channelRating = z.enum(["strong", "typical", "weak", "new"]);
export type ChannelRating = z.infer<typeof channelRating>;

/** At or above this × the channel's usual result: strong; below WEAK_BELOW: weak. */
export const STRONG_FROM = 1.2;
export const WEAK_BELOW = 0.8;
/** A channel needs this many sent posts with day-7 results before it has a usual. */
export const MIN_BASELINE_POSTS = 3;
/**
 * Buffer stores one post per channel, so a post sent to several channels
 * arrives as several posts: same text, same time. This key is equal for
 * those, and is what the posts list groups rows by and the channel breakdown
 * compares. Without a time (drafts), only identical drafts created in the
 * same minute share a key.
 */
export function composedKey(p: {
  text: string;
  sentAt: Date | string | null;
  dueAt: Date | string | null;
  createdAt: Date | string;
}): string {
  const at = p.sentAt ?? p.dueAt ?? p.createdAt;
  const minute = Math.floor(new Date(at).getTime() / 60_000);
  return `${p.text.trim()}\u0000${minute}`;
}

export const channelSlice = z.object({
  postId: z.uuid(),
  service: z.string(),
  channelName: z.string(),
  status: z.string(),
  /** This post (the page being viewed). */
  current: z.boolean(),
  /** What the forecast counts (impressions, views, reach…); null without a forecast. */
  metric: z.string().nullable(),
  /** Day-7 most likely, as forecast. */
  p50: z.number().nullable(),
  /** Day-7 most likely with the X-sourced trend lift taken out. */
  neutralP50: z.number().nullable(),
  /** How much of the forecast came from X trends: p50 / neutralP50 − 1 (0 when none). */
  xLift: z.number(),
  /** Share of the combined day-7 most likely, 0–1, raw and X-neutral. */
  share: z.number(),
  neutralShare: z.number(),
  /** The channel's median day-7 result for this metric; null until it has enough posts. */
  usual: z.number().nullable(),
  /** neutralP50 / usual; null without both. */
  vsUsual: z.number().nullable(),
  rating: channelRating,
});
export type ChannelSlice = z.infer<typeof channelSlice>;

export const channelBreakdown = z.object({
  slices: z.array(channelSlice),
  /** The forecasts count different things (views and impressions): shares are indicative. */
  mixedMetrics: z.boolean(),
  /** At least one forecast drew on X trends, so the X adjustment applied somewhere. */
  xAdjusted: z.boolean(),
  /** Siblings still waiting for a forecast. */
  pending: z.number().int(),
});
export type ChannelBreakdown = z.infer<typeof channelBreakdown>;

export type SiblingInput = {
  postId: string;
  service: string;
  channelName: string;
  status: string;
  current: boolean;
  forecast: {
    metric: string;
    p50: number;
    sources: readonly string[];
    /** The "trend" driver's multiplicative effect on the day-7 median (0.12 = +12%). */
    trendEffect: number;
    /** Sources of the trends the forecast matched, weighted by match score. */
    matched: readonly { source: string; score: number }[];
  } | null;
  /** The channel's usual day-7 result for the forecast's metric, if known. */
  usual: number | null;
};

/**
 * The day-7 median without the part of its trend lift that came from X.
 * The trend driver multiplies the median by (1 + effect); X's part of that
 * effect is its share of the matched trends, by match score.
 */
export function xNeutralP50(f: NonNullable<SiblingInput["forecast"]>): number {
  if (!f.sources.includes("x") || f.trendEffect <= 0) return f.p50;
  const total = f.matched.reduce((s, m) => s + Math.max(0, m.score), 0);
  if (total <= 0) return f.p50;
  const fromX = f.matched
    .filter((m) => m.source === "x")
    .reduce((s, m) => s + Math.max(0, m.score), 0);
  const xPart = fromX / total;
  if (xPart === 0) return f.p50;
  return (f.p50 / (1 + f.trendEffect)) * (1 + f.trendEffect * (1 - xPart));
}

export function rateChannel(vsUsual: number | null): ChannelRating {
  if (vsUsual === null) return "new";
  if (vsUsual >= STRONG_FROM) return "strong";
  if (vsUsual < WEAK_BELOW) return "weak";
  return "typical";
}

/** Build the breakdown for a post and its siblings. */
export function buildChannelBreakdown(siblings: readonly SiblingInput[]): ChannelBreakdown {
  const rows = siblings.map((s) => {
    const p50 = s.forecast ? Math.max(0, s.forecast.p50) : null;
    const neutral = s.forecast ? Math.max(0, xNeutralP50(s.forecast)) : null;
    return { s, p50, neutral };
  });
  const sum = (k: "p50" | "neutral") => rows.reduce((t, r) => t + (r[k] ?? 0), 0);
  const total = sum("p50");
  const neutralTotal = sum("neutral");
  const metrics = new Set(rows.flatMap((r) => (r.s.forecast ? [r.s.forecast.metric] : [])));

  const slices: ChannelSlice[] = rows.map(({ s, p50, neutral }) => {
    const vsUsual = neutral !== null && s.usual !== null && s.usual > 0 ? neutral / s.usual : null;
    return {
      postId: s.postId,
      service: s.service,
      channelName: s.channelName,
      status: s.status,
      current: s.current,
      metric: s.forecast?.metric ?? null,
      p50,
      neutralP50: neutral,
      xLift: p50 !== null && neutral !== null && neutral > 0 ? p50 / neutral - 1 : 0,
      share: total > 0 && p50 !== null ? p50 / total : 0,
      neutralShare: neutralTotal > 0 && neutral !== null ? neutral / neutralTotal : 0,
      usual: s.usual,
      vsUsual,
      rating: rateChannel(vsUsual),
    };
  });
  // Biggest share first; posts without a forecast last.
  slices.sort((a, b) => b.neutralShare - a.neutralShare || Number(b.current) - Number(a.current));
  return {
    slices,
    mixedMetrics: metrics.size > 1,
    xAdjusted: slices.some((s) => s.xLift > 0.0005),
    pending: siblings.filter((s) => !s.forecast).length,
  };
}

/** Median of a list; null when empty. */
export function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? (v[mid] ?? null) : ((v[mid - 1] ?? 0) + (v[mid] ?? 0)) / 2;
}
