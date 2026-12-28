CREATE TABLE "app"."autonomy_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ticket_type" text NOT NULL,
	"mode" text NOT NULL,
	CONSTRAINT "autonomy_settings_org_id_ticket_type_unique" UNIQUE("org_id","ticket_type")
);
