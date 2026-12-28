CREATE TABLE "app"."form_submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"email_hash" text NOT NULL,
	"ip_hash" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX "form_submissions_org_id_created_at_index" ON "app"."form_submissions" USING btree ("org_id","created_at");