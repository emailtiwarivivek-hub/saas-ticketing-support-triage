CREATE TABLE "app"."data_settings" (
	"org_id" text PRIMARY KEY NOT NULL,
	"retention_months" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."tickets" ADD COLUMN "erased_at" timestamp with time zone;