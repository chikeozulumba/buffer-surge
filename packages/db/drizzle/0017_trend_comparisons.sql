CREATE TABLE "trend_comparisons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"post_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"content_hash" text NOT NULL,
	"forecast_id" uuid,
	"trend_ids" uuid[] NOT NULL,
	"target_metric" text NOT NULL,
	"base" jsonb NOT NULL,
	"combined" jsonb NOT NULL,
	"trends" jsonb NOT NULL,
	"basis" text NOT NULL,
	"llm_mode" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "trend_comparisons" ADD CONSTRAINT "trend_comparisons_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trend_comparisons" ADD CONSTRAINT "trend_comparisons_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trend_comparisons" ADD CONSTRAINT "trend_comparisons_forecast_id_forecasts_id_fk" FOREIGN KEY ("forecast_id") REFERENCES "public"."forecasts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "trend_comparisons_user_created_idx" ON "trend_comparisons" USING btree ("user_id","created_at");