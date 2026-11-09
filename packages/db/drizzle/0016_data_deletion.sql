CREATE TABLE "data_deletion_requests" (
	"code" text PRIMARY KEY NOT NULL,
	"platform" text NOT NULL,
	"removed" integer NOT NULL,
	"requested_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "audience_connections" ADD COLUMN "scoped_user_id" text;