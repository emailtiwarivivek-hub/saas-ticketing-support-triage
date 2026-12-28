CREATE TABLE "app"."action_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"action" text NOT NULL,
	"params" jsonb NOT NULL,
	"params_hash" text NOT NULL,
	"reason" text NOT NULL,
	"candidates" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"idempotency_key" uuid DEFAULT gen_random_uuid() NOT NULL,
	"decided_by" text,
	"result" jsonb,
	CONSTRAINT "action_proposals_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "app"."issue_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"issue_id" uuid NOT NULL,
	"ticket_id" uuid NOT NULL,
	"announced_message_id" uuid,
	CONSTRAINT "issue_links_org_id_issue_id_ticket_id_unique" UNIQUE("org_id","issue_id","ticket_id")
);
--> statement-breakpoint
CREATE TABLE "app"."issues" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"connection_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"key" text NOT NULL,
	"url" text NOT NULL,
	"title" text NOT NULL,
	"state" text NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "issues_org_id_id_unique" UNIQUE("org_id","id"),
	CONSTRAINT "issues_org_id_connection_id_external_id_unique" UNIQUE("org_id","connection_id","external_id")
);
--> statement-breakpoint
ALTER TABLE "app"."action_proposals" ADD CONSTRAINT "action_proposals_org_id_ticket_id_tickets_org_id_id_fk" FOREIGN KEY ("org_id","ticket_id") REFERENCES "app"."tickets"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."issue_links" ADD CONSTRAINT "issue_links_org_id_issue_id_issues_org_id_id_fk" FOREIGN KEY ("org_id","issue_id") REFERENCES "app"."issues"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."issue_links" ADD CONSTRAINT "issue_links_org_id_ticket_id_tickets_org_id_id_fk" FOREIGN KEY ("org_id","ticket_id") REFERENCES "app"."tickets"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."issue_links" ADD CONSTRAINT "issue_links_org_id_announced_message_id_messages_org_id_id_fk" FOREIGN KEY ("org_id","announced_message_id") REFERENCES "app"."messages"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."issues" ADD CONSTRAINT "issues_org_id_connection_id_connections_org_id_id_fk" FOREIGN KEY ("org_id","connection_id") REFERENCES "app"."connections"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "action_proposals_org_id_ticket_id_index" ON "app"."action_proposals" USING btree ("org_id","ticket_id");--> statement-breakpoint
CREATE INDEX "issue_links_org_id_ticket_id_index" ON "app"."issue_links" USING btree ("org_id","ticket_id");