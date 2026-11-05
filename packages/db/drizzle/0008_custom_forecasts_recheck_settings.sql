ALTER TABLE "forecasts" ADD COLUMN "horizon_days" integer DEFAULT 7 NOT NULL;--> statement-breakpoint
ALTER TABLE "forecasts" ADD COLUMN "sources" text[] DEFAULT '{"google_trends","channel_history"}' NOT NULL;--> statement-breakpoint
ALTER TABLE "forecasts" ADD COLUMN "requested_by" text DEFAULT 'system' NOT NULL;--> statement-breakpoint
ALTER TABLE "user_preferences" ADD COLUMN "recheck_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "user_preferences" ADD COLUMN "recheck_lead_minutes" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "user_preferences" ADD COLUMN "recheck_drop_alert_pct" integer DEFAULT 20 NOT NULL;