CREATE TABLE "country_analyses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"post_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"country" text NOT NULL,
	"content_hash" text NOT NULL,
	"forecast_id" uuid,
	"summary" text NOT NULL,
	"factors" jsonb NOT NULL,
	"trends" jsonb NOT NULL,
	"llm_mode" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "country_analyses" ADD CONSTRAINT "country_analyses_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "country_analyses" ADD CONSTRAINT "country_analyses_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "country_analyses" ADD CONSTRAINT "country_analyses_forecast_id_forecasts_id_fk" FOREIGN KEY ("forecast_id") REFERENCES "public"."forecasts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "country_analyses_post_country_created_idx" ON "country_analyses" USING btree ("post_id","country","created_at");--> statement-breakpoint
CREATE INDEX "country_analyses_user_created_idx" ON "country_analyses" USING btree ("user_id","created_at");