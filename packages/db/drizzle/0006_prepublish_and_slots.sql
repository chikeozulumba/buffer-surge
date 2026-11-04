ALTER TABLE "posts" ADD COLUMN "recheck_scheduled_for" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "forecasts" ADD COLUMN "country_matches" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "forecasts" ADD COLUMN "best_slots" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "forecasts" ADD COLUMN "due_at" timestamp with time zone;