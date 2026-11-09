import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
  vector,
} from "drizzle-orm/pg-core";
import { user } from "./auth.ts";
import { posts } from "./buffer.ts";

/** Topics extracted from a post, each with its BGE-M3 embedding (1024 dims). */
export const postTopics = pgTable(
  "post_topics",
  {
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    topic: text("topic").notNull(),
    embedding: vector("embedding", { dimensions: 1024 }).notNull(),
    /** Which embedder produced it ("bge-m3" or "hash" offline): vectors from different ones don't compare. */
    embedder: text("embedder").notNull(),
    contentHash: text("content_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.postId, t.topic] }),
    index("post_topics_embedding_hnsw").using("hnsw", t.embedding.op("vector_cosine_ops")),
  ],
);

export type ForecastDay = { day: number; p10: number; p50: number; p90: number };
export type ForecastDriver = {
  feature: string;
  label: string;
  /** Multiplicative effect on the day-7 median: 0.12 = +12%. */
  effect: number;
};
export type MatchedTrend = { trendId: string; term: string; country: string; score: number };
/** A suggested posting time: `lift` is the change in the day-7 median vs the post's own time. */
export type BestSlot = { at: string; lift: number; basis?: "model" | "channel" | "typical" };
/** The post's closest live trend in each polled country (the country map). */
export type CountryMatch = { country: string; term: string; score: number };
/**
 * How well the post fits what's trending in a country right now, 0–1
 * (0.5 = at the match threshold). `term` is the closest trend when it matches.
 */
export type CountryScore = { country: string; fit: number; term: string | null };

/**
 * A 7-day forecast for one post: cumulative P10/P50/P90 of the target
 * metric for days 0–7, what drives it, and the post's flags. A new row per
 * forecast run, so forecast vs actual can be compared later.
 */
export const forecasts = pgTable(
  "forecasts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** posts.content_hash the forecast was made for. */
    contentHash: text("content_hash").notNull(),
    reason: text("reason").notNull(),
    /** Model version from /models, or "baseline-v1" for the cold-start rules. */
    modelVersion: text("model_version").notNull(),
    /** lightgbm | channel-baseline | service-prior */
    method: text("method").notNull(),
    /** The metric forecast (impressions, views or reach, by what the channel reports). */
    targetMetric: text("target_metric").notNull(),
    days: jsonb("days").$type<ForecastDay[]>().notNull(),
    drivers: jsonb("drivers").$type<ForecastDriver[]>().notNull(),
    explanation: text("explanation").notNull(),
    topics: text("topics").array().notNull(),
    sensitive: boolean("sensitive").default(false).notNull(),
    sensitiveReason: text("sensitive_reason"),
    trendRelevance: doublePrecision("trend_relevance").default(0).notNull(),
    matchedTrends: jsonb("matched_trends").$type<MatchedTrend[]>().default([]).notNull(),
    countryMatches: jsonb("country_matches").$type<CountryMatch[]>().default([]).notNull(),
    countryScores: jsonb("country_scores").$type<CountryScore[]>().default([]).notNull(),
    /** Up to 3 better times in the next 7 days; empty once the post is sent. */
    bestSlots: jsonb("best_slots").$type<BestSlot[]>().default([]).notNull(),
    /** posts.due_at when the forecast ran: a pre-publish re-check for an older time is stale. */
    dueAt: timestamp("due_at", { withTimezone: true }),
    /** Days forecast (days holds 0..horizon). 7 for the default; users can ask for 1–30. */
    horizonDays: integer("horizon_days").default(7).notNull(),
    /** What the forecast drew on: google_trends, channel_history (x once available). */
    sources: text("sources").array().default(["google_trends", "channel_history"]).notNull(),
    /** "system" (the default forecasts) or "user" (asked for from the post page). */
    requestedBy: text("requested_by").default("system").notNull(),
    /** "live" when Haiku and Jev were called, "offline" for the built-in fallbacks. */
    llmMode: text("llm_mode").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("forecasts_post_created_idx").on(t.postId, t.createdAt)],
);

/** One suggested rewrite of a post's caption, scored against the original. */
export type CaptionVariant = {
  text: string;
  /** What the rewrite tries, in a few words ("Fewer hashtags"). */
  angle: string;
  /** What changed against the original, from the features ("3 hashtags instead of 9"). */
  changes: string[];
  /** Day-7 median change vs the original caption: 0.12 = +12%. */
  lift: number;
  /** Expected day-7 total for this caption. */
  p10: number;
  p50: number;
  p90: number;
  sensitive: boolean;
  sensitiveReason: string | null;
  /** 0–1 fit with what's trending in the user's countries (0.5 = at the match threshold). */
  trendFit: number;
};

/**
 * Caption ideas for an unsent post, asked for from the post page: up to
 * three rewrites, each scored against the original caption with the same
 * model (or, before a channel has a model, typical effects). A new row per
 * request; the latest for the post's current content is the one shown.
 */
export const captionVariants = pgTable(
  "caption_variants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** posts.content_hash the ideas were made for: stale once the post changes. */
    contentHash: text("content_hash").notNull(),
    /** The default forecast the ideas are scored against. */
    forecastId: uuid("forecast_id").references(() => forecasts.id, { onDelete: "set null" }),
    targetMetric: text("target_metric").notNull(),
    /** The original caption's expected day-7 total, for comparison. */
    original: jsonb("original").$type<{ p10: number; p50: number; p90: number }>().notNull(),
    variants: jsonb("variants").$type<CaptionVariant[]>().notNull(),
    /** "model" (LightGBM scored each caption) or "typical" (built-in content effects). */
    basis: text("basis").notNull(),
    /** "live" when Haiku wrote them, "offline" for the built-in rewrites. */
    llmMode: text("llm_mode").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("caption_variants_post_created_idx").on(t.postId, t.createdAt)],
);

/** Mirrors countryFactor in packages/shared/src/country-analysis.ts. */
export type CountryFactor = {
  kind: "trends" | "timing" | "demographics" | "socio-economic" | "politics" | "culture";
  title: string;
  detail: string;
  effect: "helps" | "hurts" | "watch";
};
/** Mirrors countryTrend in packages/shared/src/country-analysis.ts. */
export type CountryTrend = {
  term: string;
  source: "google" | "x";
  volume: number | null;
  similarity: number;
  matched: boolean;
};

/**
 * One post's analysis for one country: the live trends closest to it (Google
 * and X) and a written note on how it could land there. Made on demand by the
 * ML worker; the public country facts it used come from the API.
 */
export const countryAnalyses = pgTable(
  "country_analyses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** ISO 3166-1 alpha-2. */
    country: text("country").notNull(),
    /** posts.content_hash the analysis was made for: stale once the post changes. */
    contentHash: text("content_hash").notNull(),
    forecastId: uuid("forecast_id").references(() => forecasts.id, { onDelete: "set null" }),
    summary: text("summary").notNull(),
    factors: jsonb("factors").$type<CountryFactor[]>().notNull(),
    trends: jsonb("trends").$type<CountryTrend[]>().notNull(),
    /** "live" when Haiku wrote the note, "offline" for the rule-based one. */
    llmMode: text("llm_mode").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("country_analyses_post_country_created_idx").on(t.postId, t.country, t.createdAt),
    index("country_analyses_user_created_idx").on(t.userId, t.createdAt),
  ],
);
export type CountryAnalysisRow = typeof countryAnalyses.$inferSelect;

/**
 * Anonymised benchmarks: typical day-7 results of similar sent posts, pooled
 * from users who opted in. Rebuilt nightly; only groups with enough distinct
 * accounts are stored, so no one account's results can be read from them.
 * "any" in content_type or daypart is a coarser group.
 */
export const benchmarks = pgTable(
  "benchmarks",
  {
    service: text("service").notNull(),
    metric: text("metric").notNull(),
    /** "video", "image", "link", "text" or "any". */
    contentType: text("content_type").notNull(),
    /** "morning", "afternoon", "evening", "night" (the channel's local time) or "any". */
    daypart: text("daypart").notNull(),
    accounts: integer("accounts").notNull(),
    posts: integer("posts").notNull(),
    p25: doublePrecision("p25").notNull(),
    p50: doublePrecision("p50").notNull(),
    p75: doublePrecision("p75").notNull(),
    computedAt: timestamp("computed_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.service, t.metric, t.contentType, t.daypart] })],
);

/** Mirrors comparisonTrend in packages/shared/src/compare.ts. */
export type ComparisonTrendRow = {
  trendId: string;
  term: string;
  source: string;
  country: string;
  approxTraffic: number | null;
  similarity: number;
  fit: number;
  matched: boolean;
  lift: number;
  p50: number;
};

/**
 * Compare: a post scored against trends the user picked on the Trends page,
 * against its own default forecast. Made by the ML worker on request.
 */
export const trendComparisons = pgTable(
  "trend_comparisons",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** posts.content_hash it was made for: stale once the post changes. */
    contentHash: text("content_hash").notNull(),
    /** The default forecast it's compared against. */
    forecastId: uuid("forecast_id").references(() => forecasts.id, { onDelete: "set null" }),
    trendIds: uuid("trend_ids").array().notNull(),
    targetMetric: text("target_metric").notNull(),
    base: jsonb("base").$type<{ p10: number; p50: number; p90: number }>().notNull(),
    combined: jsonb("combined")
      .$type<{
        p10: number;
        p50: number;
        p90: number;
        lift: number;
        fit: number;
        sensitive: boolean;
        sensitiveReason: string | null;
      }>()
      .notNull(),
    trends: jsonb("trends").$type<ComparisonTrendRow[]>().notNull(),
    /** "model" (LightGBM) or "typical" (built-in trend effects). */
    basis: text("basis").notNull(),
    llmMode: text("llm_mode").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("trend_comparisons_user_created_idx").on(t.userId, t.createdAt)],
);
