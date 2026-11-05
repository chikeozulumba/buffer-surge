import { z } from "zod";

// ── Forecasts (apps/api → apps/web) ───────────────────────────────────

const isoDate = z.iso.datetime({ offset: true });

export const FORECAST_DAYS = 8; // cumulative days 0–7 (the default forecast)

/** Timelines a user can ask for. The model predicts days 0–7; longer ones extend its curve. */
export const FORECAST_HORIZONS = [1, 3, 7, 14, 30] as const;
export const MODEL_HORIZON_DAYS = 7;
export const forecastHorizon = z.union(
  FORECAST_HORIZONS.map((h) => z.literal(h)) as [
    z.ZodLiteral<1>,
    z.ZodLiteral<3>,
    z.ZodLiteral<7>,
    z.ZodLiteral<14>,
    z.ZodLiteral<30>,
  ],
);

/** What a forecast can draw on. X needs the paid X API (release 2), so it's not available yet. */
export const FORECAST_SOURCES = [
  {
    id: "google_trends",
    name: "Google Trends",
    description: "What's trending in your target countries now",
    available: true,
  },
  {
    id: "channel_history",
    name: "Channel history",
    description: "How this channel's past posts did",
    available: true,
  },
  {
    id: "x",
    name: "X (Twitter) trends",
    description: "Needs X API access, which isn't set up yet",
    available: false,
  },
] as const;
export type ForecastSourceId = (typeof FORECAST_SOURCES)[number]["id"];
export const forecastSource = z.enum(["google_trends", "channel_history", "x"]);
export const DEFAULT_SOURCES: ForecastSourceId[] = ["google_trends", "channel_history"];

export const createForecastRequest = z.object({
  horizonDays: forecastHorizon,
  sources: z
    .array(forecastSource)
    .refine((s) => new Set(s).size === s.length, "Each source once")
    .refine(
      (s) => s.every((id) => FORECAST_SOURCES.find((f) => f.id === id)?.available),
      "X trends aren't available yet",
    ),
});
export type CreateForecastRequest = z.infer<typeof createForecastRequest>;

export const forecastDay = z.object({
  day: z.number().int().min(0).max(30),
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
  /** Cumulative days 0..horizonDays. */
  days: z.array(forecastDay).min(2).max(31),
  horizonDays: z.number().int().min(1).max(30),
  sources: z.array(forecastSource),
  /** "system" for the default forecasts, "user" for ones asked for on the post page. */
  requestedBy: z.enum(["system", "user"]),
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
  /** Every forecast for the post, newest first: the defaults and the ones the user asked for. */
  forecasts: z.array(forecastView),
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
