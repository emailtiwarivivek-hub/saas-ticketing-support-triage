CREATE TABLE "app"."budgets" (
	"org_id" text PRIMARY KEY NOT NULL,
	"monthly_limit_usd" numeric(12, 2) NOT NULL,
	"warned_percent" integer DEFAULT 0 NOT NULL,
	"warned_month" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app"."spend_reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ticket_id" uuid,
	"usd" numeric(12, 6) NOT NULL
);
--> statement-breakpoint
CREATE INDEX "spend_reservations_org_id_index" ON "app"."spend_reservations" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "agent_runs_org_id_created_at_index" ON "app"."agent_runs" USING btree ("org_id","created_at");