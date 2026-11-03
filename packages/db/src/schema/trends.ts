import {
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export type TrendNews = { title: string; url: string; source: string | null };

/**
 * A search trending in one country, from Google Trends' Trending Now RSS.
 * One row per (source, country, term): a term that trends again extends its row.
 */
export const trends = pgTable(
  "trends",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    source: text("source").notNull(),
    country: text("country").notNull(),
    term: text("term").notNull(),
    /** normalizeTerm(term): what matching and caching key on. */
    normalizedTerm: text("normalized_term").notNull(),
    approxTraffic: integer("approx_traffic"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
    /** last_seen_at + TREND_TTL_MS: the expiry clock on the Trends page. */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    picture: text("picture"),
    pictureSource: text("picture_source"),
    news: jsonb("news").$type<TrendNews[]>().default([]).notNull(),
  },
  (t) => [
    uniqueIndex("trends_source_country_term_uq").on(t.source, t.country, t.normalizedTerm),
    index("trends_country_expires_idx").on(t.country, t.expiresAt),
  ],
);

/**
 * Time series for trend matching: RSS traffic per poll and vendor keyword
 * interest per hour. A TimescaleDB hypertable on `ts` (sql/post).
 */
export const trendSeries = pgTable(
  "trend_series",
  {
    ts: timestamp("ts", { withTimezone: true }).notNull(),
    /** "google_rss" (approx searches) or "vendor:<name>" (interest 0–100). */
    source: text("source").notNull(),
    country: text("country").notNull(),
    normalizedTerm: text("normalized_term").notNull(),
    value: doublePrecision("value").notNull(),
  },
  // Hypertable unique keys must include the time column.
  (t) => [primaryKey({ columns: [t.source, t.country, t.normalizedTerm, t.ts] })],
);

/** Health of each country's hourly RSS poll. */
export const trendPollState = pgTable("trend_poll_state", {
  country: text("country").primaryKey(),
  lastPolledAt: timestamp("last_polled_at", { withTimezone: true }),
  lastSucceededAt: timestamp("last_succeeded_at", { withTimezone: true }),
  lastError: text("last_error"),
  itemCount: integer("item_count").default(0).notNull(),
});
