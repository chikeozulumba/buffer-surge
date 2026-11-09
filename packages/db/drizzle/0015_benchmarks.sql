CREATE TABLE "benchmarks" (
	"service" text NOT NULL,
	"metric" text NOT NULL,
	"content_type" text NOT NULL,
	"daypart" text NOT NULL,
	"accounts" integer NOT NULL,
	"posts" integer NOT NULL,
	"p25" double precision NOT NULL,
	"p50" double precision NOT NULL,
	"p75" double precision NOT NULL,
	"computed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "benchmarks_service_metric_content_type_daypart_pk" PRIMARY KEY("service","metric","content_type","daypart")
);
--> statement-breakpoint
ALTER TABLE "user_preferences" ADD COLUMN "share_benchmarks" boolean DEFAULT false NOT NULL;