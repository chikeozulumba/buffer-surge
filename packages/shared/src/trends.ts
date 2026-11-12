import { z } from "zod";
import { countryCode } from "./countries.ts";

/**
 * The 10 countries Surge polls hourly (Trending Now RSS `geo` codes).
 * A default set, chosen for Buffer's larger English-speaking and European
 * markets plus Nigeria, India and Brazil; change it here.
 */
export const TREND_COUNTRIES = [
  { code: "US", name: "United States" },
  { code: "GB", name: "United Kingdom" },
  { code: "CA", name: "Canada" },
  { code: "AU", name: "Australia" },
  { code: "IN", name: "India" },
  { code: "NG", name: "Nigeria" },
  { code: "ZA", name: "South Africa" },
  { code: "DE", name: "Germany" },
  { code: "FR", name: "France" },
  { code: "BR", name: "Brazil" },
] as const;

export type TrendCountry = (typeof TREND_COUNTRIES)[number]["code"];
export const trendCountry = z.enum(
  TREND_COUNTRIES.map((c) => c.code) as [TrendCountry, ...TrendCountry[]],
);

/** How often each country's feed is polled. */
export const TRENDS_POLL_EVERY_MS = 60 * 60 * 1000;

/**
 * A trend stays live while it's in the feed; once Google stops listing it,
 * it expires this long after it was last seen (one missed hourly poll is
 * tolerated).
 */
export const TREND_TTL_MS = 2 * 60 * 60 * 1000;

/**
 * Keyword interest is cached this long per term and country. A day: the
 * vendor is paid per request, and a 7-day curve barely moves in a day.
 */
export const KEYWORD_CACHE_TTL_S = 24 * 60 * 60;

/** Redis key for cached keyword interest; written by the worker, read by the api. */
export const keywordCacheKey = (country: string, normalizedTerm: string) =>
  `surge:trends-keyword:${country.toUpperCase()}:${normalizedTerm}`;

/** One keyword-interest job per term, country and hour, however many viewers ask. */
export const keywordJobId = (country: string, normalizedTerm: string, now: Date) =>
  `kw-${country.toUpperCase()}-${base64url(normalizedTerm)}-h${Math.floor(now.getTime() / 3_600_000)}`;

/** UTF-8 base64url without padding (same as Node's Buffer "base64url"), browser-safe. */
function base64url(text: string): string {
  let bin = "";
  for (const byte of new TextEncoder().encode(text)) bin += String.fromCharCode(byte);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * How search interest moved: the last 24 hours' average against the days
 * before, as a ratio change (+0.35 = 35% higher). Null without enough points.
 */
export function interestChange(
  points: readonly { ts: string | Date; value: number }[],
): number | null {
  if (points.length < 12) return null;
  const end = new Date(points.at(-1)?.ts ?? 0).getTime();
  const recent = points.filter((p) => end - new Date(p.ts).getTime() < 24 * 3_600_000);
  const before = points.filter((p) => end - new Date(p.ts).getTime() >= 24 * 3_600_000);
  if (!recent.length || !before.length) return null;
  const avg = (xs: typeof points) => xs.reduce((t, p) => t + p.value, 0) / xs.length;
  const b = avg(before);
  return b < 1 ? null : Math.round((avg(recent) / b - 1) * 100) / 100;
}

// ── Internal API responses ─────────────────────────────────────────────

const isoDate = z.iso.datetime({ offset: true });

/** The Google Trends RSS source in the trends table. */
export const GOOGLE_SOURCE = "google_rss";

/** Trend sources by name, in the order the Trends page lists them. */
export const TREND_SOURCE_NAMES: Readonly<Record<string, string>> = {
  google_rss: "Google Trends",
  x: "X",
  youtube: "YouTube",
  wikipedia: "Wikipedia",
  mastodon: "Mastodon",
};
export const trendSourceName = (source: string) => TREND_SOURCE_NAMES[source] ?? source;

/** What a trend's approxTraffic counts, per source ("12K+ searches"). */
export const TREND_SOURCE_UNITS: Readonly<Record<string, string>> = {
  google_rss: "searches",
  x: "posts",
  youtube: "views",
  wikipedia: "views",
  mastodon: "posts today",
};
export const trendSourceUnit = (source: string) => TREND_SOURCE_UNITS[source] ?? "searches";

/**
 * Polling and lifetime per free trend source. Wikipedia publishes a day's
 * most-read list once a day; Mastodon and YouTube move within hours.
 */
export const SOCIAL_TREND_SOURCES = {
  wikipedia: { pollEveryMs: 6 * 3_600_000, ttlMs: 30 * 3_600_000, max: 25 },
  mastodon: { pollEveryMs: 2 * 3_600_000, ttlMs: 4 * 3_600_000, max: 20 },
  youtube: { pollEveryMs: 3 * 3_600_000, ttlMs: 6 * 3_600_000, max: 25 },
} as const;

export const trendSummary = z.object({
  id: z.uuid(),
  /** "google_rss", "x", or a test source. */
  source: z.string(),
  country: countryCode,
  term: z.string(),
  approxTraffic: z.number().int().nullable(),
  startedAt: isoDate,
  lastSeenAt: isoDate,
  expiresAt: isoDate,
  picture: z.string().nullable(),
  pictureSource: z.string().nullable(),
  news: z.array(z.object({ title: z.string(), url: z.string(), source: z.string().nullable() })),
});
export type TrendSummary = z.infer<typeof trendSummary>;

export const trendsResponse = z.object({
  country: countryCode,
  refreshedAt: isoDate.nullable(),
  nextRefreshAt: isoDate.nullable(),
  /** Set when the last poll failed; the list is then older than an hour. */
  stale: z.boolean(),
  trends: z.array(trendSummary),
});
export type TrendsResponse = z.infer<typeof trendsResponse>;

/** Trends by id (live or not), for comparisons that span countries. */
export const trendsLookupResponse = z.object({ trends: z.array(trendSummary) });

export const keywordInterestResponse = z.discriminatedUnion("status", [
  z.object({ status: z.literal("pending") }),
  z.object({
    status: z.literal("ready"),
    term: z.string(),
    country: countryCode,
    vendor: z.string(),
    sample: z.boolean(),
    fetchedAt: isoDate,
    points: z.array(z.object({ ts: isoDate, value: z.number() })),
  }),
]);
export type KeywordInterestResponse = z.infer<typeof keywordInterestResponse>;

/**
 * X (Twitter) trends: `GET /2/trends/by/woeid/:woeid` needs a paid X API app
 * (X_BEARER_TOKEN). Polled every 3 hours, and only for countries users target,
 * to keep reads (billed per trend) down.
 */
export const X_TRENDS_POLL_EVERY_MS = 3 * 60 * 60 * 1000;
/** Trends per poll (the API allows 1–50). */
export const X_TRENDS_PER_POLL = 30;
/** How long an X trend stays live after the poll that last saw it. */
export const X_TREND_TTL_MS = 4 * 60 * 60 * 1000;
/** The `source` of X trends in the trends table and trend_series. */
export const X_SOURCE = "x";

/** Yahoo WOEIDs of the countries X publishes trends for. */
export const X_WOEIDS: Readonly<Record<string, number>> = {
  AE: 23424738,
  AR: 23424747,
  AT: 23424750,
  AU: 23424748,
  BE: 23424757,
  BH: 23424753,
  BR: 23424768,
  BY: 23424765,
  CA: 23424775,
  CH: 23424957,
  CL: 23424782,
  CO: 23424787,
  DE: 23424829,
  DK: 23424796,
  DO: 23424800,
  DZ: 23424740,
  EC: 23424801,
  EG: 23424802,
  ES: 23424950,
  FR: 23424819,
  GB: 23424975,
  GH: 23424824,
  GR: 23424833,
  GT: 23424834,
  ID: 23424846,
  IE: 23424803,
  IL: 23424852,
  IN: 23424848,
  IT: 23424853,
  JO: 23424860,
  JP: 23424856,
  KE: 23424863,
  KR: 23424868,
  KW: 23424870,
  LB: 23424873,
  LV: 23424874,
  MX: 23424900,
  MY: 23424901,
  NG: 23424908,
  NL: 23424909,
  NO: 23424910,
  NZ: 23424916,
  OM: 23424898,
  PA: 23424924,
  PE: 23424919,
  PH: 23424934,
  PK: 23424922,
  PL: 23424923,
  PR: 23424935,
  PT: 23424925,
  QA: 23424930,
  RU: 23424936,
  SA: 23424938,
  SE: 23424954,
  SG: 23424948,
  TH: 23424960,
  TR: 23424969,
  UA: 23424976,
  US: 23424977,
  VE: 23424982,
  VN: 23424984,
  ZA: 23424942,
};
