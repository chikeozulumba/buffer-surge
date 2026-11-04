import { z } from "zod";

// ── Forecasts (apps/api → apps/web) ───────────────────────────────────

const isoDate = z.iso.datetime({ offset: true });

export const FORECAST_DAYS = 8; // cumulative days 0–7

export const forecastDay = z.object({
  day: z.number().int().min(0).max(7),
  p10: z.number(),
  p50: z.number(),
  p90: z.number(),
});
export type ForecastDay = z.infer<typeof forecastDay>;

export const forecastDriver = z.object({
  feature: z.string(),
  label: z.string(),
  /** Multiplicative effect on the day-7 median: 0.12 = +12%; 0 for context-only drivers. */
  effect: z.number(),
});
export type ForecastDriver = z.infer<typeof forecastDriver>;

export const forecastMethod = z.enum(["lightgbm", "channel-baseline", "service-prior"]);
export type ForecastMethod = z.infer<typeof forecastMethod>;

export const forecastView = z.object({
  id: z.uuid(),
  createdAt: isoDate,
  reason: z.string(),
  method: forecastMethod,
  modelVersion: z.string(),
  targetMetric: z.string(),
  days: z.array(forecastDay).length(FORECAST_DAYS),
  drivers: z.array(forecastDriver),
  explanation: z.string(),
  topics: z.array(z.string()),
  sensitive: z.boolean(),
  sensitiveReason: z.string().nullable(),
  trendRelevance: z.number(),
  matchedTrends: z.array(z.object({ term: z.string(), country: z.string(), score: z.number() })),
  countryMatches: z.array(z.object({ country: z.string(), term: z.string(), score: z.number() })),
  /**
   * Trend fit per country, 0–1: how closely the post matches what's trending
   * there now (0.5 = at the match threshold). Buffer doesn't report results by
   * country, so this is the per-country signal. Empty on older forecasts.
   */
  countryScores: z.array(
    z.object({ country: z.string(), fit: z.number().min(0).max(1), term: z.string().nullable() }),
  ),
  /** Up to 3 better times in the next 7 days (empty once sent, or when the post's time is best). */
  bestSlots: z.array(
    z.object({
      at: isoDate,
      lift: z.number(),
      /** The model, this channel's own timing, or typical timing for the platform. */
      basis: z.enum(["model", "channel", "typical"]).default("typical"),
    }),
  ),
  llmMode: z.enum(["live", "partial", "offline"]),
  /** Made for the post as it is now (text, media, channel and due time). */
  current: z.boolean(),
});
export type ForecastView = z.infer<typeof forecastView>;

export const prePublishCheck = z.object({
  checkedAt: isoDate,
  /** The post's due time the check ran for. */
  dueAt: isoDate.nullable(),
  sensitive: z.boolean(),
  sensitiveReason: z.string().nullable(),
  /** Raised by this check, not by the forecast before it. */
  newlySensitive: z.boolean(),
  /** Day-7 median vs the forecast before it: 0.1 = 10% higher. Null without one. */
  p50Change: z.number().nullable(),
  /** Trends matched now that weren't before. */
  newTrends: z.array(z.string()),
});
export type PrePublishCheck = z.infer<typeof prePublishCheck>;

export const actualDay = z.object({
  day: z.number().int().min(0).max(7),
  value: z.number(),
  capturedAt: isoDate,
});
export type ActualDay = z.infer<typeof actualDay>;

export const postForecastResponse = z.object({
  /** For sent posts, the last forecast made before it went out (what actuals are compared to). */
  forecast: forecastView.nullable(),
  /** A forecast for the post as it is now is still on its way. */
  pending: z.boolean(),
  /** Cumulative values of the forecast's target metric, from metric snapshots. */
  actual: z.array(actualDay),
  recheck: prePublishCheck.nullable(),
  /** When the pre-publish re-check will run, for scheduled posts. */
  recheckAt: isoDate.nullable(),
  /** Every forecast run's day-7 median, oldest first: how the estimate moved. */
  revisions: z.array(z.object({ at: isoDate, p50: z.number(), reason: z.string() })),
  /** Recent search traffic (Google's approximate searches, hourly) for the matched trends. */
  trendMomentum: z.array(
    z.object({
      term: z.string(),
      country: z.string(),
      points: z.array(z.object({ ts: isoDate, value: z.number() })),
    }),
  ),
});
export type PostForecastResponse = z.infer<typeof postForecastResponse>;

// ── Forecast vs actual ────────────────────────────────────────────────

export type ActualVerdict = "below" | "within" | "above";

export function verdictFor(day: ForecastDay, value: number): ActualVerdict {
  if (value < day.p10) return "below";
  if (value > day.p90) return "above";
  return "within";
}

export type ForecastVsActual = {
  /** The latest day with an actual value. */
  day: number;
  actual: number;
  forecast: ForecastDay;
  verdict: ActualVerdict;
  /** (actual − P50) / P50. */
  error: number;
  /** Days with actuals that landed inside P10–P90. */
  within: number;
  of: number;
};

/** How the actuals so far compare with the forecast, or null before the first snapshot. */
export function forecastVsActual(
  days: readonly ForecastDay[],
  actual: readonly ActualDay[],
): ForecastVsActual | null {
  const byDay = new Map(days.map((d) => [d.day, d]));
  const points = actual.filter((a) => byDay.has(a.day)).sort((a, b) => a.day - b.day);
  const last = points.at(-1);
  const forecast = last && byDay.get(last.day);
  if (!last || !forecast) return null;
  const within = points.filter((a) => {
    const f = byDay.get(a.day);
    return f && verdictFor(f, a.value) === "within";
  }).length;
  return {
    day: last.day,
    actual: last.value,
    forecast,
    verdict: verdictFor(forecast, last.value),
    error: forecast.p50 > 0 ? (last.value - forecast.p50) / forecast.p50 : 0,
    within,
    of: points.length,
  };
}
