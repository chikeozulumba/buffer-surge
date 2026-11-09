import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth.ts";

/** Mirrors audienceShare in packages/shared/src/audience.ts. */
export type AudienceShare = { key: string; share: number };

/**
 * A user's own Instagram or YouTube account, connected read-only for
 * audience insights. Tokens are encrypted with BETTER_AUTH_SECRET (like the
 * Buffer tokens in `account`).
 */
export const audienceConnections = pgTable(
  "audience_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** "instagram" or "youtube". */
    platform: text("platform").notNull(),
    externalId: text("external_id").notNull(),
    /** Instagram: the app-scoped user id from the token exchange (Meta's callbacks may name either). */
    scopedUserId: text("scoped_user_id"),
    accountName: text("account_name").notNull(),
    accessToken: text("access_token").notNull(),
    refreshToken: text("refresh_token"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /** "pending" (first sync queued), "ok", "reauth_required" or "error". */
    status: text("status").default("pending").notNull(),
    lastError: text("last_error"),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("audience_connections_user_platform_uq").on(t.userId, t.platform)],
);

/** The latest audience breakdown per connection (replaced on each sync). */
export const audienceSnapshots = pgTable(
  "audience_snapshots",
  {
    connectionId: uuid("connection_id")
      .primaryKey()
      .references(() => audienceConnections.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** "followers" (Instagram) or "views" (YouTube). */
    basis: text("basis").notNull(),
    countries: jsonb("countries").$type<AudienceShare[]>().notNull(),
    ages: jsonb("ages").$type<AudienceShare[]>().notNull(),
    genders: jsonb("genders").$type<AudienceShare[]>().notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("audience_snapshots_user_idx").on(t.userId)],
);

/**
 * Data deletion requests from a platform (Meta's data deletion callback):
 * the confirmation code the user can look up, and when the data went.
 * Holds no user data: the connection and its audience are already deleted.
 */
export const dataDeletionRequests = pgTable("data_deletion_requests", {
  code: text("code").primaryKey(),
  platform: text("platform").notNull(),
  /** How many connections were removed (0: none were stored). */
  removed: integer("removed").notNull(),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull(),
});
