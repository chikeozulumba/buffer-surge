CREATE TABLE "post_metrics_daily" (
	"post_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"day" smallint NOT NULL,
	"metric" text NOT NULL,
	"type" text NOT NULL,
	"unit" text NOT NULL,
	"value" double precision NOT NULL,
	"captured_at" timestamp with time zone NOT NULL,
	"synced_at" timestamp with time zone NOT NULL,
	"buffer_updated_at" timestamp with time zone,
	CONSTRAINT "post_metrics_daily_post_id_day_metric_pk" PRIMARY KEY("post_id","day","metric")
);
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "metrics" jsonb;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "metrics_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "metrics_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "snapshots_scheduled_for" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "post_metrics_daily" ADD CONSTRAINT "post_metrics_daily_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_metrics_daily" ADD CONSTRAINT "post_metrics_daily_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "post_metrics_daily_user_idx" ON "post_metrics_daily" USING btree ("user_id");