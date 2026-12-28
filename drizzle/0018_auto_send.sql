CREATE TABLE "app"."draft_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"draft_id" uuid NOT NULL,
	"reviewer_id" text NOT NULL,
	"outcome" text NOT NULL,
	"critical" boolean DEFAULT false NOT NULL,
	CONSTRAINT "draft_reviews_org_id_draft_id_unique" UNIQUE("org_id","draft_id")
);
--> statement-breakpoint
CREATE TABLE "control"."flags" (
	"name" text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."autonomy_settings" ADD COLUMN "changed_at" timestamp with time zone DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."autonomy_settings" ADD COLUMN "agent_version" text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."drafts" ADD COLUMN "ticket_type" text;
--> statement-breakpoint
ALTER TABLE "app"."drafts" ADD COLUMN "agent_version" text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."drafts" ADD COLUMN "auto_send_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "app"."drafts" ADD COLUMN "sampled" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "app"."drafts" ADD CONSTRAINT "drafts_org_id_id_unique" UNIQUE("org_id","id");
--> statement-breakpoint
ALTER TABLE "app"."draft_reviews" ADD CONSTRAINT "draft_reviews_org_id_draft_id_drafts_org_id_id_fk" FOREIGN KEY ("org_id","draft_id") REFERENCES "app"."drafts"("org_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "drafts_org_id_ticket_type_agent_version_index" ON "app"."drafts" USING btree ("org_id","ticket_type","agent_version");