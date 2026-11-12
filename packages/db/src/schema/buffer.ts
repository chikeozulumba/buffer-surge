import { relations, sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { account, user } from "./auth.ts";

// Mirrors of Buffer data, read through the read-only client. Every row is
// scoped to the Surge user whose Buffer grant read it, so two Surge users in
// the same Buffer organization each get their own copy.

/** A Buffer channel (one social profile: an Instagram account, a LinkedIn page…). */
export const bufferChannels = pgTable(
  "buffer_channels",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    bufferChannelId: text("buffer_channel_id").notNull(),
    organizationId: text("organization_id").notNull(),
    name: text("name").notNull(),
    displayName: text("display_name"),
    /** Buffer `Service`: instagram, linkedin, facebook, twitter, … Kept as text: Buffer adds services. */
    service: text("service").notNull(),
    avatar: text("avatar"),
    timezone: text("timezone"),
    isDisconnected: boolean("is_disconnected").default(false).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [uniqueIndex("buffer_channels_user_channel_uq").on(t.userId, t.bufferChannelId)],
);

/** Buffer post asset, as stored in `posts.assets`. */
export type PostAsset = {
  type: string;
  mimeType: string;
  source: string;
  thumbnail: string | null;
};

/** One Buffer post metric (impressions, likes, …), as stored in `posts.metrics`. */
export type PostMetric = { name: string; type: string; unit: string; value: number };

/** Buffer tag, as stored in `posts.tags`. */
export type PostTag = { id: string; name: string };

/** A Buffer post: draft, scheduled, sent or failed. */
export const posts = pgTable(
  "posts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => bufferChannels.id, { onDelete: "cascade" }),
    bufferPostId: text("buffer_post_id").notNull(),
    organizationId: text("organization_id").notNull(),
    /** Buffer `PostStatus` (draft, needs_approval, scheduled, sending, sent, error). Text, so a new status can't break sync. */
    status: text("status").notNull(),
    service: text("service").notNull(),
    text: text("text").notNull(),
    assets: jsonb("assets").$type<PostAsset[]>().default([]).notNull(),
    tags: jsonb("tags").$type<PostTag[]>().default([]).notNull(),
    externalLink: text("external_link"),
    dueAt: timestamp("due_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    bufferCreatedAt: timestamp("buffer_created_at", { withTimezone: true }).notNull(),
    bufferUpdatedAt: timestamp("buffer_updated_at", { withTimezone: true }).notNull(),
    /** sha256 of the fields a forecast depends on (text, channel, due time, assets). */
    contentHash: text("content_hash").notNull(),
    /** content_hash of the last forecast job queued; differs from content_hash until one is. */
    forecastQueuedHash: text("forecast_queued_hash"),
    /** Latest metrics Buffer reports for a sent post (refreshed by buffer-sync while it's recent). */
    metrics: jsonb("metrics").$type<PostMetric[]>(),
    /** Buffer's metricsUpdatedAt: when Buffer last refreshed those numbers. */
    metricsUpdatedAt: timestamp("metrics_updated_at", { withTimezone: true }),
    /** When Surge last read the metrics from Buffer. */
    metricsSyncedAt: timestamp("metrics_synced_at", { withTimezone: true }),
    /** The sent_at that metric-snapshot jobs were scheduled for (rescheduled if it changes). */
    snapshotsScheduledFor: timestamp("snapshots_scheduled_for", { withTimezone: true }),
    /** Buffer's isCustomScheduled: true when the user picked the time, false when Buffer's
     * queue / posting schedule did. Null until read. */
    isCustomScheduled: boolean("is_custom_scheduled"),
    /** Buffer's shareMode (addToQueue, shareNext, shareNow, customScheduled, …). */
    shareMode: text("share_mode"),
    /** The due_at a pre-publish re-check was queued for (queued again if the post is rescheduled). */
    recheckScheduledFor: timestamp("recheck_scheduled_for", { withTimezone: true }),
    /** Set when the post no longer appears in Buffer (deleted there). */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).defaultNow().notNull(),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("posts_user_buffer_post_uq").on(t.userId, t.bufferPostId),
    index("posts_user_status_idx").on(t.userId, t.status),
    index("posts_channel_idx").on(t.channelId),
    // Feed order: sent time, else due time, else creation time.
    index("posts_user_sort_idx").on(
      t.userId,
      sql`coalesce(${t.sentAt}, ${t.dueAt}, ${t.bufferCreatedAt})`,
    ),
  ],
);

/**
 * A sent post's metrics at the end of each of its first 8 days (day 0 =
 * the first 24 hours after sent_at), one row per metric. Values are
 * cumulative, as Buffer reports them. Filled by the metric-snapshot job.
 */
export const postMetricsDaily = pgTable(
  "post_metrics_daily",
  {
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    day: smallint("day").notNull(),
    metric: text("metric").notNull(),
    type: text("type").notNull(),
    unit: text("unit").notNull(),
    value: doublePrecision("value").notNull(),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull(),
    /** posts.metrics_synced_at at capture: how fresh the numbers were. */
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull(),
    /** Buffer's metricsUpdatedAt at capture. */
    bufferUpdatedAt: timestamp("buffer_updated_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.postId, t.day, t.metric] }),
    index("post_metrics_daily_user_idx").on(t.userId),
  ],
);

export const postChangeKind = pgEnum("post_change_kind", ["created", "updated", "deleted"]);

/** One row per detected change to a post, from successive `buffer-sync` reads. */
export const postChanges = pgTable(
  "post_changes",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: postChangeKind("kind").notNull(),
    changedFields: text("changed_fields").array().default(sql`'{}'::text[]`).notNull(),
    /** Changed fields before and after (whole snapshot for `created`). */
    before: jsonb("before").$type<Record<string, unknown>>(),
    after: jsonb("after").$type<Record<string, unknown>>(),
    detectedAt: timestamp("detected_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("post_changes_post_idx").on(t.postId, t.detectedAt)],
);

export const bufferSyncStatus = pgEnum("buffer_sync_status", [
  "pending",
  "ok",
  "error",
  "reauth_required",
]);

/** Sync health per Buffer connection (Better Auth `account` row with providerId "buffer"). */
export const bufferSyncState = pgTable("buffer_sync_state", {
  accountId: text("account_id")
    .primaryKey()
    .references(() => account.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  status: bufferSyncStatus("status").default("pending").notNull(),
  lastStartedAt: timestamp("last_started_at", { withTimezone: true }),
  lastSucceededAt: timestamp("last_succeeded_at", { withTimezone: true }),
  lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
  lastError: text("last_error"),
  consecutiveFailures: integer("consecutive_failures").default(0).notNull(),
  postsSeen: integer("posts_seen").default(0).notNull(),
  /** When organizations and channels were last read (they're re-read every 6 hours). */
  structureSyncedAt: timestamp("structure_synced_at", { withTimezone: true }),
  /** When older sent posts' results were last read (once a day; see buffer-sync). */
  metricsBackfilledAt: timestamp("metrics_backfilled_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

export const bufferChannelRelations = relations(bufferChannels, ({ many }) => ({
  posts: many(posts),
}));

export const postRelations = relations(posts, ({ one, many }) => ({
  channel: one(bufferChannels, { fields: [posts.channelId], references: [bufferChannels.id] }),
  changes: many(postChanges),
  dailyMetrics: many(postMetricsDaily),
}));

export const postMetricsDailyRelations = relations(postMetricsDaily, ({ one }) => ({
  post: one(posts, { fields: [postMetricsDaily.postId], references: [posts.id] }),
}));

export const postChangeRelations = relations(postChanges, ({ one }) => ({
  post: one(posts, { fields: [postChanges.postId], references: [posts.id] }),
}));

/**
 * A user's own Buffer personal API key, given in Settings → Integrations.
 * Buffer serves post results (metrics) only to personal keys, never to app
 * clients, so the sync reads results with this key and everything else with
 * the Sign in with Buffer grant. Encrypted with BETTER_AUTH_SECRET.
 */
export const bufferApiKeys = pgTable("buffer_api_keys", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  encryptedKey: text("encrypted_key").notNull(),
  /** The key's last four characters, to show which key is saved. */
  last4: text("last4").notNull(),
  /** The Buffer account the key belongs to (must match the signed-in one). */
  bufferAccountId: text("buffer_account_id").notNull(),
  verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull(),
  /** Set when Buffer later rejects the key; the sync stops using it. */
  lastError: text("last_error"),
  lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});
