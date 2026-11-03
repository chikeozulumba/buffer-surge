CREATE TYPE "public"."buffer_sync_status" AS ENUM('pending', 'ok', 'error', 'reauth_required');--> statement-breakpoint
CREATE TYPE "public"."post_change_kind" AS ENUM('created', 'updated', 'deleted');--> statement-breakpoint
CREATE TABLE "buffer_channels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"buffer_channel_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"display_name" text,
	"service" text NOT NULL,
	"avatar" text,
	"timezone" text,
	"is_disconnected" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "buffer_sync_state" (
	"account_id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"status" "buffer_sync_status" DEFAULT 'pending' NOT NULL,
	"last_started_at" timestamp with time zone,
	"last_succeeded_at" timestamp with time zone,
	"last_error_at" timestamp with time zone,
	"last_error" text,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"posts_seen" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "post_changes" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"post_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"kind" "post_change_kind" NOT NULL,
	"changed_fields" text[] DEFAULT '{}'::text[] NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"detected_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"channel_id" uuid NOT NULL,
	"buffer_post_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"status" text NOT NULL,
	"service" text NOT NULL,
	"text" text NOT NULL,
	"assets" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"external_link" text,
	"due_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"buffer_created_at" timestamp with time zone NOT NULL,
	"buffer_updated_at" timestamp with time zone NOT NULL,
	"content_hash" text NOT NULL,
	"forecast_queued_hash" text,
	"deleted_at" timestamp with time zone,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "buffer_channels" ADD CONSTRAINT "buffer_channels_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "buffer_sync_state" ADD CONSTRAINT "buffer_sync_state_account_id_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "buffer_sync_state" ADD CONSTRAINT "buffer_sync_state_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_changes" ADD CONSTRAINT "post_changes_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_changes" ADD CONSTRAINT "post_changes_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_channel_id_buffer_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."buffer_channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "buffer_channels_user_channel_uq" ON "buffer_channels" USING btree ("user_id","buffer_channel_id");--> statement-breakpoint
CREATE INDEX "post_changes_post_idx" ON "post_changes" USING btree ("post_id","detected_at");--> statement-breakpoint
CREATE UNIQUE INDEX "posts_user_buffer_post_uq" ON "posts" USING btree ("user_id","buffer_post_id");--> statement-breakpoint
CREATE INDEX "posts_user_status_idx" ON "posts" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "posts_channel_idx" ON "posts" USING btree ("channel_id");--> statement-breakpoint
CREATE INDEX "posts_user_sort_idx" ON "posts" USING btree ("user_id",coalesce("sent_at", "due_at", "buffer_created_at"));