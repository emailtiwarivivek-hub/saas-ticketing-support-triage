CREATE TABLE "app"."accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"domain" text NOT NULL,
	"tier" text DEFAULT 'standard' NOT NULL,
	CONSTRAINT "accounts_org_id_id_unique" UNIQUE("org_id","id"),
	CONSTRAINT "accounts_org_id_domain_unique" UNIQUE("org_id","domain")
);
--> statement-breakpoint
CREATE TABLE "app"."agent_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ticket_id" uuid,
	"step" text NOT NULL,
	"model" text NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"cache_read_tokens" integer DEFAULT 0 NOT NULL,
	"cache_write_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"cost_usd" numeric(12, 6) DEFAULT '0' NOT NULL,
	"duration_ms" integer NOT NULL,
	"outcome" text NOT NULL,
	"error_code" text
);
--> statement-breakpoint
CREATE TABLE "app"."drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"body" text NOT NULL,
	"citations" jsonb NOT NULL,
	"checks" jsonb NOT NULL,
	"status" text NOT NULL,
	"edit_ratio" real,
	"sent_message_id" uuid,
	CONSTRAINT "drafts_org_id_message_id_unique" UNIQUE("org_id","message_id")
);
--> statement-breakpoint
CREATE TABLE "app"."handoff_briefs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"content" jsonb NOT NULL,
	CONSTRAINT "handoff_briefs_org_id_message_id_unique" UNIQUE("org_id","message_id")
);
--> statement-breakpoint
CREATE TABLE "app"."knowledge_chunks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"doc_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"heading" text NOT NULL,
	"text" text NOT NULL,
	"search" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('english', "heading"), 'A') || setweight(to_tsvector('english', "text"), 'B')) STORED NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app"."knowledge_docs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source" text NOT NULL,
	"origin" text NOT NULL,
	"title" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"error" text,
	"upload" "bytea",
	"content_hash" text,
	"refreshed_at" timestamp with time zone,
	CONSTRAINT "knowledge_docs_org_id_id_unique" UNIQUE("org_id","id"),
	CONSTRAINT "knowledge_docs_org_id_source_origin_unique" UNIQUE("org_id","source","origin")
);
--> statement-breakpoint
CREATE TABLE "app"."triage_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"result" jsonb,
	"escalation_reasons" text[] NOT NULL,
	"corrected_type" text,
	"corrected_by" text,
	CONSTRAINT "triage_results_org_id_message_id_unique" UNIQUE("org_id","message_id")
);
--> statement-breakpoint
ALTER TABLE "app"."contacts" ADD COLUMN "account_id" uuid;--> statement-breakpoint
ALTER TABLE "app"."tickets" ADD COLUMN "type" text;--> statement-breakpoint
ALTER TABLE "app"."tickets" ADD COLUMN "ai_state" text;--> statement-breakpoint
ALTER TABLE "app"."agent_runs" ADD CONSTRAINT "agent_runs_org_id_ticket_id_tickets_org_id_id_fk" FOREIGN KEY ("org_id","ticket_id") REFERENCES "app"."tickets"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."drafts" ADD CONSTRAINT "drafts_org_id_ticket_id_tickets_org_id_id_fk" FOREIGN KEY ("org_id","ticket_id") REFERENCES "app"."tickets"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."drafts" ADD CONSTRAINT "drafts_org_id_message_id_messages_org_id_id_fk" FOREIGN KEY ("org_id","message_id") REFERENCES "app"."messages"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."handoff_briefs" ADD CONSTRAINT "handoff_briefs_org_id_ticket_id_tickets_org_id_id_fk" FOREIGN KEY ("org_id","ticket_id") REFERENCES "app"."tickets"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."handoff_briefs" ADD CONSTRAINT "handoff_briefs_org_id_message_id_messages_org_id_id_fk" FOREIGN KEY ("org_id","message_id") REFERENCES "app"."messages"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."knowledge_chunks" ADD CONSTRAINT "knowledge_chunks_org_id_doc_id_knowledge_docs_org_id_id_fk" FOREIGN KEY ("org_id","doc_id") REFERENCES "app"."knowledge_docs"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."triage_results" ADD CONSTRAINT "triage_results_org_id_ticket_id_tickets_org_id_id_fk" FOREIGN KEY ("org_id","ticket_id") REFERENCES "app"."tickets"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."triage_results" ADD CONSTRAINT "triage_results_org_id_message_id_messages_org_id_id_fk" FOREIGN KEY ("org_id","message_id") REFERENCES "app"."messages"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_runs_org_id_ticket_id_index" ON "app"."agent_runs" USING btree ("org_id","ticket_id");--> statement-breakpoint
CREATE INDEX "drafts_org_id_ticket_id_index" ON "app"."drafts" USING btree ("org_id","ticket_id");--> statement-breakpoint
CREATE INDEX "handoff_briefs_org_id_ticket_id_index" ON "app"."handoff_briefs" USING btree ("org_id","ticket_id");--> statement-breakpoint
CREATE INDEX "knowledge_chunks_org_id_doc_id_index" ON "app"."knowledge_chunks" USING btree ("org_id","doc_id");--> statement-breakpoint
CREATE INDEX "knowledge_chunks_search_index" ON "app"."knowledge_chunks" USING gin ("search");--> statement-breakpoint
CREATE INDEX "triage_results_org_id_ticket_id_index" ON "app"."triage_results" USING btree ("org_id","ticket_id");--> statement-breakpoint
ALTER TABLE "app"."contacts" ADD CONSTRAINT "contacts_org_id_account_id_accounts_org_id_id_fk" FOREIGN KEY ("org_id","account_id") REFERENCES "app"."accounts"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "contacts_org_id_account_id_index" ON "app"."contacts" USING btree ("org_id","account_id");