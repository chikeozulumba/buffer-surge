CREATE TABLE "buffer_api_keys" (
	"user_id" text PRIMARY KEY NOT NULL,
	"encrypted_key" text NOT NULL,
	"last4" text NOT NULL,
	"buffer_account_id" text NOT NULL,
	"verified_at" timestamp with time zone NOT NULL,
	"last_error" text,
	"last_error_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_preferences" ADD COLUMN "dismissed_notices" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "buffer_api_keys" ADD CONSTRAINT "buffer_api_keys_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;