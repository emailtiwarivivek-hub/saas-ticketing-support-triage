CREATE TABLE "app"."access_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"system_id" uuid NOT NULL,
	"level" text NOT NULL,
	"reason" text NOT NULL,
	"expires_on" date,
	"state" text DEFAULT 'unconfirmed' NOT NULL,
	"params_hash" text NOT NULL,
	"message_id" uuid,
	"problem" text,
	"state_since" timestamp with time zone DEFAULT now() NOT NULL,
	"reminded_at" timestamp with time zone,
	"it_told_at" timestamp with time zone,
	"provisioned_by" text,
	"note" text,
	"removal_ticket_id" uuid,
	CONSTRAINT "access_requests_org_id_id_unique" UNIQUE("org_id","id"),
	CONSTRAINT "access_requests_org_id_ticket_id_unique" UNIQUE("org_id","ticket_id")
);
--> statement-breakpoint
CREATE TABLE "app"."approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"access_request_id" uuid NOT NULL,
	"approver_id" uuid NOT NULL,
	"role" text NOT NULL,
	"decision" text,
	"comment" text,
	"params_hash" text NOT NULL,
	"decided_at" timestamp with time zone,
	"code_hash" text,
	"code_expires_at" timestamp with time zone,
	"code_attempts" integer DEFAULT 0 NOT NULL,
	"codes_sent" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "approvals_org_id_id_unique" UNIQUE("org_id","id"),
	CONSTRAINT "approvals_org_id_access_request_id_role_unique" UNIQUE("org_id","access_request_id","role")
);
--> statement-breakpoint
CREATE TABLE "app"."confirmations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"request_message_id" uuid,
	"params_hash" text,
	"answer" text,
	"answered_at" timestamp with time zone,
	CONSTRAINT "confirmations_org_id_id_unique" UNIQUE("org_id","id")
);
--> statement-breakpoint
CREATE TABLE "app"."employees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"department" text DEFAULT '' NOT NULL,
	"manager_id" uuid,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "employees_org_id_id_unique" UNIQUE("org_id","id"),
	CONSTRAINT "employees_org_id_email_unique" UNIQUE("org_id","email")
);
--> statement-breakpoint
CREATE TABLE "app"."systems" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"owner_employee_id" uuid,
	"sensitivity" text NOT NULL,
	"access_levels" text[] NOT NULL,
	CONSTRAINT "systems_org_id_id_unique" UNIQUE("org_id","id"),
	CONSTRAINT "systems_org_id_name_unique" UNIQUE("org_id","name")
);
--> statement-breakpoint
ALTER TABLE "app"."inbound_emails" ADD COLUMN "signed_in" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."knowledge_docs" ADD COLUMN "audience" text DEFAULT 'public' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."access_requests" ADD CONSTRAINT "access_requests_org_id_ticket_id_tickets_org_id_id_fk" FOREIGN KEY ("org_id","ticket_id") REFERENCES "app"."tickets"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."access_requests" ADD CONSTRAINT "access_requests_org_id_employee_id_employees_org_id_id_fk" FOREIGN KEY ("org_id","employee_id") REFERENCES "app"."employees"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."access_requests" ADD CONSTRAINT "access_requests_org_id_system_id_systems_org_id_id_fk" FOREIGN KEY ("org_id","system_id") REFERENCES "app"."systems"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."access_requests" ADD CONSTRAINT "access_requests_org_id_message_id_messages_org_id_id_fk" FOREIGN KEY ("org_id","message_id") REFERENCES "app"."messages"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."access_requests" ADD CONSTRAINT "access_requests_org_id_removal_ticket_id_tickets_org_id_id_fk" FOREIGN KEY ("org_id","removal_ticket_id") REFERENCES "app"."tickets"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."approvals" ADD CONSTRAINT "approvals_org_id_access_request_id_access_requests_org_id_id_fk" FOREIGN KEY ("org_id","access_request_id") REFERENCES "app"."access_requests"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."approvals" ADD CONSTRAINT "approvals_org_id_approver_id_employees_org_id_id_fk" FOREIGN KEY ("org_id","approver_id") REFERENCES "app"."employees"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."confirmations" ADD CONSTRAINT "confirmations_org_id_ticket_id_tickets_org_id_id_fk" FOREIGN KEY ("org_id","ticket_id") REFERENCES "app"."tickets"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."confirmations" ADD CONSTRAINT "confirmations_org_id_request_message_id_messages_org_id_id_fk" FOREIGN KEY ("org_id","request_message_id") REFERENCES "app"."messages"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."employees" ADD CONSTRAINT "employees_org_id_manager_id_employees_org_id_id_fk" FOREIGN KEY ("org_id","manager_id") REFERENCES "app"."employees"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."systems" ADD CONSTRAINT "systems_org_id_owner_employee_id_employees_org_id_id_fk" FOREIGN KEY ("org_id","owner_employee_id") REFERENCES "app"."employees"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "access_requests_org_id_state_index" ON "app"."access_requests" USING btree ("org_id","state");--> statement-breakpoint
CREATE INDEX "approvals_org_id_approver_id_index" ON "app"."approvals" USING btree ("org_id","approver_id");--> statement-breakpoint
CREATE INDEX "confirmations_org_id_ticket_id_index" ON "app"."confirmations" USING btree ("org_id","ticket_id");--> statement-breakpoint
CREATE INDEX "confirmations_org_id_request_message_id_index" ON "app"."confirmations" USING btree ("org_id","request_message_id");