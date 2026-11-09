CREATE TABLE "news_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"country" text NOT NULL,
	"category" text NOT NULL,
	"title" text NOT NULL,
	"url" text NOT NULL,
	"domain" text NOT NULL,
	"language" text NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "public_holidays" (
	"country" text NOT NULL,
	"date" date NOT NULL,
	"name" text NOT NULL,
	"local_name" text NOT NULL,
	"national" boolean NOT NULL,
	"types" text[] DEFAULT '{}' NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	CONSTRAINT "public_holidays_country_date_name_pk" PRIMARY KEY("country","date","name")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "news_events_country_url_uq" ON "news_events" USING btree ("country","url");--> statement-breakpoint
CREATE INDEX "news_events_country_seen_idx" ON "news_events" USING btree ("country","seen_at");