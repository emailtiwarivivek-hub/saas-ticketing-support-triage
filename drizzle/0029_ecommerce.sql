CREATE TABLE "app"."refund_limits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"currency" text NOT NULL,
	"per_refund" numeric DEFAULT '0' NOT NULL,
	"per_day" numeric DEFAULT '0' NOT NULL,
	"max_order_age_days" integer NOT NULL,
	CONSTRAINT "refund_limits_org_id_currency_unique" UNIQUE("org_id","currency")
);
--> statement-breakpoint
CREATE TABLE "app"."return_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"window_days" integer NOT NULL,
	"conditions" text DEFAULT '' NOT NULL,
	"excluded_tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"return_shipping_paid_by" text NOT NULL,
	CONSTRAINT "return_policies_org_id_unique" UNIQUE("org_id")
);
--> statement-breakpoint
CREATE TABLE "app"."ticket_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"external_order_id" text,
	"order_name" text NOT NULL,
	"verified_by" text,
	"verified_at" timestamp with time zone,
	"denied_at" timestamp with time zone,
	"problem" text,
	CONSTRAINT "ticket_orders_org_id_ticket_id_order_name_unique" UNIQUE("org_id","ticket_id","order_name")
);
--> statement-breakpoint
ALTER TABLE "app"."action_proposals" ADD COLUMN "started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."ticket_orders" ADD CONSTRAINT "ticket_orders_org_id_ticket_id_tickets_org_id_id_fk" FOREIGN KEY ("org_id","ticket_id") REFERENCES "app"."tickets"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."ticket_orders" ADD CONSTRAINT "ticket_orders_org_id_connection_id_connections_org_id_id_fk" FOREIGN KEY ("org_id","connection_id") REFERENCES "app"."connections"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ticket_orders_org_id_external_order_id_index" ON "app"."ticket_orders" USING btree ("org_id","external_order_id");