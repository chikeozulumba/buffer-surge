CREATE TABLE "alert_checks" (
	"alert_id" uuid NOT NULL,
	"checked_at" timestamp with time zone NOT NULL,
	"score" smallint NOT NULL,
	"breakdown" jsonb NOT NULL,
	"sources_used" text[] NOT NULL,
	"sensitive" boolean DEFAULT false NOT NULL,
	CONSTRAINT "alert_checks_alert_id_checked_at_pk" PRIMARY KEY("alert_id","checked_at")
);
--> statement-breakpoint
CREATE TABLE "alert_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"alert_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"trigger_id" uuid
);
--> statement-breakpoint
CREATE TABLE "alert_keywords" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"alert_id" uuid NOT NULL,
	"rank" smallint NOT NULL,
	"keyword" text NOT NULL,
	"normalized" text NOT NULL,
	"origin" text NOT NULL,
	"embedding" vector(1024),
	"embedder" text
);
--> statement-breakpoint
CREATE TABLE "alert_triggers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"alert_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"threshold" smallint NOT NULL,
	"consecutive" smallint DEFAULT 2 NOT NULL,
	"repeat_after_minutes" integer,
	"actions" jsonb NOT NULL,
	"last_fired_at" timestamp with time zone,
	"armed" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"post_id" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"ended_reason" text,
	"interval_minutes" smallint DEFAULT 30 NOT NULL,
	"countries" text[] NOT NULL,
	"sources" text[] NOT NULL,
	"ends_at" timestamp with time zone,
	"last_checked_at" timestamp with time zone,
	"last_score" smallint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"alert_id" uuid,
	"channel" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"link" text,
	"read_at" timestamp with time zone,
	"delivery_status" text DEFAULT 'queued' NOT NULL,
	"provider_id" text,
	"dedup_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_preferences" ADD COLUMN "alert_emails" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "user_preferences" ADD COLUMN "quiet_start" integer DEFAULT 22 NOT NULL;--> statement-breakpoint
ALTER TABLE "user_preferences" ADD COLUMN "quiet_end" integer DEFAULT 7 NOT NULL;--> statement-breakpoint
ALTER TABLE "alert_checks" ADD CONSTRAINT "alert_checks_alert_id_alerts_id_fk" FOREIGN KEY ("alert_id") REFERENCES "public"."alerts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_events" ADD CONSTRAINT "alert_events_alert_id_alerts_id_fk" FOREIGN KEY ("alert_id") REFERENCES "public"."alerts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_events" ADD CONSTRAINT "alert_events_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_keywords" ADD CONSTRAINT "alert_keywords_alert_id_alerts_id_fk" FOREIGN KEY ("alert_id") REFERENCES "public"."alerts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_triggers" ADD CONSTRAINT "alert_triggers_alert_id_alerts_id_fk" FOREIGN KEY ("alert_id") REFERENCES "public"."alerts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_alert_id_alerts_id_fk" FOREIGN KEY ("alert_id") REFERENCES "public"."alerts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "alert_events_alert_at_idx" ON "alert_events" USING btree ("alert_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "alert_keywords_rank_uq" ON "alert_keywords" USING btree ("alert_id","rank");--> statement-breakpoint
CREATE UNIQUE INDEX "alert_keywords_term_uq" ON "alert_keywords" USING btree ("alert_id","normalized");--> statement-breakpoint
CREATE UNIQUE INDEX "alerts_post_live_uq" ON "alerts" USING btree ("post_id") WHERE "alerts"."status" <> 'ended';--> statement-breakpoint
CREATE INDEX "alerts_user_idx" ON "alerts" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "notifications_user_created_idx" ON "notifications" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_dedup_uq" ON "notifications" USING btree ("dedup_key");