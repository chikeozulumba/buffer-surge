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

/** Keyword interest is cached this long per term and country. */
export const KEYWORD_CACHE_TTL_S = 60 * 60;

/** Redis key for cached keyword interest; written by the worker, read by the api. */
export const keywordCacheKey = (country: string, normalizedTerm: string) =>
  `surge:trends-keyword:${country.toUpperCase()}:${normalizedTerm}`;

// ── Internal API responses ─────────────────────────────────────────────

const isoDate = z.iso.datetime({ offset: true });

export const trendSummary = z.object({
  id: z.uuid(),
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
