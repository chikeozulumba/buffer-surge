import { boolean, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { user } from "./auth.ts";

/** Per-user settings. A user without a row hasn't picked target countries yet. */
export const userPreferences = pgTable("user_preferences", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  /** 1–5 ISO codes from TREND_COUNTRIES: where the user's audience is. */
  targetCountries: text("target_countries").array().notNull(),
  /** Pre-publish check: on or off, how long before the due time it runs, and the
   * forecast drop (percent) it flags. */
  recheckEnabled: boolean("recheck_enabled").default(true).notNull(),
  recheckLeadMinutes: integer("recheck_lead_minutes").default(30).notNull(),
  recheckDropAlertPct: integer("recheck_drop_alert_pct").default(20).notNull(),
  /** Onboarding tours the user has finished or dismissed ("posts", "post"). */
  toursSeen: text("tours_seen").array().default([]).notNull(),
  /** Opted in to anonymised benchmarks: this user's results join the pooled figures. Off by default. */
  shareBenchmarks: boolean("share_benchmarks").default(false).notNull(),
  /** Alert emails on or off (in-app notifications always show). */
  alertEmails: boolean("alert_emails").default(true).notNull(),
  /** Quiet hours for alert messages, local hours 0–23 (start > end spans midnight). */
  quietStart: integer("quiet_start").default(22).notNull(),
  quietEnd: integer("quiet_end").default(7).notNull(),
  /** In-app notices the user has dismissed ("buffer-api-key"). */
  dismissedNotices: text("dismissed_notices").array().default([]).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});
