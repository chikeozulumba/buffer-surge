CREATE TABLE "trend_poll_state" (
	"country" text PRIMARY KEY NOT NULL,
	"last_polled_at" timestamp with time zone,
	"last_succeeded_at" timestamp with time zone,
	"last_error" text,
	"item_count" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trend_series" (
	"ts" timestamp with time zone NOT NULL,
	"source" text NOT NULL,
	"country" text NOT NULL,
	"normalized_term" text NOT NULL,
	"value" double precision NOT NULL,
	CONSTRAINT "trend_series_source_country_normalized_term_ts_pk" PRIMARY KEY("source","country","normalized_term","ts")
);
--> statement-breakpoint
CREATE TABLE "trends" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"country" text NOT NULL,
	"term" text NOT NULL,
	"normalized_term" text NOT NULL,
	"approx_traffic" integer,
	"started_at" timestamp with time zone NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"picture" text,
	"picture_source" text,
	"news" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "trends_source_country_term_uq" ON "trends" USING btree ("source","country","normalized_term");--> statement-breakpoint
CREATE INDEX "trends_country_expires_idx" ON "trends" USING btree ("country","expires_at");