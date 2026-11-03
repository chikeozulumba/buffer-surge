CREATE TABLE "forecasts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"post_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"content_hash" text NOT NULL,
	"reason" text NOT NULL,
	"model_version" text NOT NULL,
	"method" text NOT NULL,
	"target_metric" text NOT NULL,
	"days" jsonb NOT NULL,
	"drivers" jsonb NOT NULL,
	"explanation" text NOT NULL,
	"topics" text[] NOT NULL,
	"sensitive" boolean DEFAULT false NOT NULL,
	"sensitive_reason" text,
	"trend_relevance" double precision DEFAULT 0 NOT NULL,
	"matched_trends" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"llm_mode" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "post_topics" (
	"post_id" uuid NOT NULL,
	"topic" text NOT NULL,
	"embedding" vector(1024) NOT NULL,
	"embedder" text NOT NULL,
	"content_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "post_topics_post_id_topic_pk" PRIMARY KEY("post_id","topic")
);
--> statement-breakpoint
ALTER TABLE "forecasts" ADD CONSTRAINT "forecasts_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecasts" ADD CONSTRAINT "forecasts_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_topics" ADD CONSTRAINT "post_topics_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "forecasts_post_created_idx" ON "forecasts" USING btree ("post_id","created_at");--> statement-breakpoint
CREATE INDEX "post_topics_embedding_hnsw" ON "post_topics" USING hnsw ("embedding" vector_cosine_ops);