import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from "drizzle-orm/pg-core";
import { user } from "./auth.ts";
import { posts } from "./buffer.ts";

/**
 * Alerts (docs/specs/alerts.md): a scheduled post's keywords, checked
 * against trends on a schedule; triggers act when the score crosses a
 * threshold. Everything cascades from the user and the post.
 */
export const alerts = pgTable(
  "alerts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    /** "active", "paused" or "ended". */
    status: text("status").default("active").notNull(),
    /** Why it ended: "sent", "deleted", "rescheduled", "expired" or "user". */
    endedReason: text("ended_reason"),
    intervalMinutes: smallint("interval_minutes").default(30).notNull(),
    countries: text("countries").array().notNull(),
    /** "google", "x", "search", "news". */
    sources: text("sources").array().notNull(),
    /** Null: when the post goes out. */
    endsAt: timestamp("ends_at", { withTimezone: true }),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    lastScore: smallint("last_score"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [
    // One live alert per post.
    uniqueIndex("alerts_post_live_uq").on(t.postId).where(sql`${t.status} <> 'ended'`),
    index("alerts_user_idx").on(t.userId, t.status),
  ],
);

export const alertKeywords = pgTable(
  "alert_keywords",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    alertId: uuid("alert_id")
      .notNull()
      .references(() => alerts.id, { onDelete: "cascade" }),
    /** 1–9, 1 = most important. */
    rank: smallint("rank").notNull(),
    keyword: text("keyword").notNull(),
    /** normalizeTerm(keyword): the cache key for search interest. */
    normalized: text("normalized").notNull(),
    /** "hashtag", "topic", "phrase" or "user". */
    origin: text("origin").notNull(),
    /** BGE-M3 embedding, filled by the ML worker on its first check. */
    embedding: vector("embedding", { dimensions: 1024 }),
    embedder: text("embedder"),
  },
  (t) => [
    uniqueIndex("alert_keywords_rank_uq").on(t.alertId, t.rank),
    uniqueIndex("alert_keywords_term_uq").on(t.alertId, t.normalized),
  ],
);

export type AlertActionRow =
  | "email"
  | "in_app"
  | "suggest_time"
  | "tie_in_caption"
  | "hold_warning";

export const alertTriggers = pgTable("alert_triggers", {
  id: uuid("id").primaryKey().defaultRandom(),
  alertId: uuid("alert_id")
    .notNull()
    .references(() => alerts.id, { onDelete: "cascade" }),
  /** "rising" (score ≥ threshold) or "falling" (score < threshold). */
  direction: text("direction").notNull(),
  threshold: smallint("threshold").notNull(),
  consecutive: smallint("consecutive").default(2).notNull(),
  /** Null: fire once. */
  repeatAfterMinutes: integer("repeat_after_minutes"),
  actions: jsonb("actions").$type<AlertActionRow[]>().notNull(),
  lastFiredAt: timestamp("last_fired_at", { withTimezone: true }),
  /** False after firing until the score passes back (hysteresis); a once trigger stays off. */
  armed: boolean("armed").default(true).notNull(),
});

/** Mirrors keywordScore in packages/shared/src/alerts.ts, plus the raw signals. */
export type AlertCheckBreakdown = {
  keywords: {
    keyword: string;
    rank: number;
    score: number;
    country: string | null;
    trend: {
      term: string;
      source: string;
      country: string;
      volume: number | null;
      fit: number;
    } | null;
    signals: { trend: number | null; search: number | null; news: number | null };
    raw: { trend: number | null; search: number | null; news: number | null };
    momentum: "rising" | "steady" | "falling" | null;
    /** The same per target country (the ML worker's percentile history reads these). */
    perCountry?: Record<string, unknown>;
  }[];
  sensitiveReason: string | null;
  /** Trend terms the sensitivity flag was last asked about. */
  trendTerms?: string[];
};

/** One check per alert per run. A TimescaleDB hypertable on checked_at, kept 90 days (sql/post). */
export const alertChecks = pgTable(
  "alert_checks",
  {
    alertId: uuid("alert_id")
      .notNull()
      .references(() => alerts.id, { onDelete: "cascade" }),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull(),
    score: smallint("score").notNull(),
    breakdown: jsonb("breakdown").$type<AlertCheckBreakdown>().notNull(),
    sourcesUsed: text("sources_used").array().notNull(),
    sensitive: boolean("sensitive").default(false).notNull(),
  },
  (t) => [primaryKey({ columns: [t.alertId, t.checkedAt] })],
);

/** The activity feed: what happened to an alert, newest first. */
export const alertEvents = pgTable(
  "alert_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    alertId: uuid("alert_id")
      .notNull()
      .references(() => alerts.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    at: timestamp("at", { withTimezone: true }).defaultNow().notNull(),
    /** created | edited | paused | resumed | checked | fired | notified | failed | ended */
    kind: text("kind").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>().default({}).notNull(),
    triggerId: uuid("trigger_id"),
  },
  (t) => [index("alert_events_alert_at_idx").on(t.alertId, t.at)],
);

/** In-app notifications and every delivery (email, …), with its status. */
export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    alertId: uuid("alert_id").references(() => alerts.id, { onDelete: "cascade" }),
    /** "in_app" or "email". */
    channel: text("channel").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    link: text("link"),
    readAt: timestamp("read_at", { withTimezone: true }),
    /** queued | sent | delivered | bounced | failed | skipped */
    deliveryStatus: text("delivery_status").default("queued").notNull(),
    providerId: text("provider_id"),
    /** Dedup: one per trigger, check and action. */
    dedupKey: text("dedup_key"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("notifications_user_created_idx").on(t.userId, t.createdAt),
    uniqueIndex("notifications_dedup_uq").on(t.dedupKey),
  ],
);
