import { z } from "zod";
import { countryAudience } from "./audience.ts";

/** Country analyses per user per day (live mode calls Haiku). */
export const COUNTRY_ANALYSES_PER_DAY = 30;
/** Trends move: an analysis older than this is shown as out of date. */
export const COUNTRY_ANALYSIS_FRESH_MS = 24 * 3600 * 1000;

export const countryFact = z.object({
  key: z.string(),
  label: z.string(),
  value: z.number(),
  year: z.number().int(),
  format: z.enum(["count", "percent", "usd", "index"]),
});
export type CountryFact = z.infer<typeof countryFact>;

/** A live trend in the country, scored against the post. */
export const countryTrend = z.object({
  term: z.string(),
  /** "google": Google Trends searches; "x": posts on X. */
  source: z.enum(["google", "x", "youtube", "wikipedia", "mastodon"]),
  /** Approximate searches (Google) or post count (X); null when not reported. */
  volume: z.number().nullable(),
  /** Cosine similarity to the post, 0–1. */
  similarity: z.number(),
  matched: z.boolean(),
});
export type CountryTrend = z.infer<typeof countryTrend>;

export const COUNTRY_FACTOR_KINDS = [
  "trends",
  "timing",
  "demographics",
  "socio-economic",
  "politics",
  "culture",
] as const;

export const countryFactor = z.object({
  kind: z.enum(COUNTRY_FACTOR_KINDS),
  title: z.string(),
  detail: z.string(),
  /** How it bears on this post: in its favour, against it, or one to keep an eye on. */
  effect: z.enum(["helps", "hurts", "watch"]),
});
export type CountryFactor = z.infer<typeof countryFactor>;

export const countryAnalysis = z.object({
  id: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
  summary: z.string(),
  factors: z.array(countryFactor),
  trends: z.array(countryTrend),
  llmMode: z.enum(["live", "offline"]),
  /** Made for an earlier version of the post, or over a day ago (trends have moved). */
  stale: z.boolean(),
});
export type CountryAnalysis = z.infer<typeof countryAnalysis>;

export const countryLocalTime = z.object({
  /** "Tue 14:00", or "Tue 09:00–12:00" across several time zones. */
  label: z.string(),
  zones: z.number().int().positive(),
  /** Every zone's local hour falls in 07:00–22:59. */
  waking: z.boolean(),
});
export type CountryLocalTime = z.infer<typeof countryLocalTime>;

export const countryHoliday = z.object({
  date: z.iso.date(),
  name: z.string(),
  localName: z.string(),
  /** Nationwide (false: only some regions). */
  national: z.boolean(),
  /** Falls on the post's day in the country (local date). */
  onPostDay: z.boolean(),
});
export type CountryHoliday = z.infer<typeof countryHoliday>;

export const countryLanguageItem = z.object({
  name: z.string(),
  /** Share of the population who speak it, as a first or second language. */
  percent: z.number(),
  official: z.boolean(),
});

export const countryNewsItem = z.object({
  title: z.string(),
  url: z.string(),
  domain: z.string(),
  category: z.enum(["politics", "crisis"]),
  seenAt: z.iso.datetime({ offset: true }),
});
export type CountryNewsItem = z.infer<typeof countryNewsItem>;

export const countryViewResponse = z.object({
  country: z.string().length(2),
  name: z.string(),
  /** The forecast's trend fit for this country, 0–1; null without a forecast. */
  fit: z.number().nullable(),
  term: z.string().nullable(),
  /** When the post goes (or went) out, in the country's time; null for drafts. */
  localTime: countryLocalTime.nullable(),
  facts: z.array(countryFact),
  /** Public holidays within 3 days of the post (or the next 14 days for drafts). Nager.Date. */
  holidays: z.array(countryHoliday),
  /** Languages spoken, most widely first (Unicode CLDR). */
  languages: z.array(countryLanguageItem),
  /** Political and crisis headlines from the country's media, last 48 hours (GDELT). */
  news: z.array(countryNewsItem),
  /** The user's own audience in this country, per connected platform. */
  audience: z.array(countryAudience),
  /**
   * Google search interest in the post's main topic there over the last 7 days
   * (the keyword vendor). Pending while it's fetched; null without a topic.
   */
  searchInterest: z
    .discriminatedUnion("status", [
      z.object({ status: z.literal("pending"), term: z.string() }),
      z.object({
        status: z.literal("ready"),
        term: z.string(),
        vendor: z.string(),
        /** Sample data from the fake vendor (no vendor login set). */
        sample: z.boolean(),
        /** Last 24 hours against the days before (+0.35 = 35% higher); null if too little data. */
        change: z.number().nullable(),
        points: z.array(z.object({ ts: z.iso.datetime({ offset: true }), value: z.number() })),
      }),
    ])
    .nullable(),
  /** X trends are collected for this country (X API set up and the country supported). */
  xTrends: z.boolean(),
  analysis: countryAnalysis.nullable(),
});
export type CountryViewResponse = z.infer<typeof countryViewResponse>;

export const createCountryAnalysisResponse = z.object({
  status: z.literal("queued"),
  jobId: z.string(),
});

export const countryAnalysisRequestStatus = z.object({
  state: z.enum(["queued", "running", "done", "skipped", "failed", "unknown"]),
  analysisId: z.string().nullable(),
  message: z.string().nullable(),
});
export type CountryAnalysisRequestStatus = z.infer<typeof countryAnalysisRequestStatus>;

/** What the ML worker gets with a "country" job: the facts and local time the API worked out. */
export const countryContext = z.object({
  name: z.string(),
  facts: z.array(countryFact),
  localTime: z.string().nullable(),
  /** Every zone's local hour is 07:00–22:59; null for drafts. */
  waking: z.boolean().nullable(),
  holidays: z.array(countryHoliday).default([]),
  languages: z.array(countryLanguageItem).default([]),
  news: z.array(countryNewsItem.pick({ title: true, category: true, domain: true })).default([]),
  /** The user's own audience there, per connected platform. */
  audience: z.array(countryAudience).default([]),
  /** Real (not sample) search interest in the post's topic, when it was ready. */
  searchInterest: z
    .object({ term: z.string(), change: z.number().nullable(), vendor: z.string() })
    .nullable()
    .default(null),
});
export type CountryContext = z.infer<typeof countryContext>;
