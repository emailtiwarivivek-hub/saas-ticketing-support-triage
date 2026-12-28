CREATE SCHEMA "control";
--> statement-breakpoint
CREATE TABLE "app"."connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"provider" text NOT NULL,
	"external_org_id" text NOT NULL,
	"credentials_encrypted" text NOT NULL,
	"key_version" integer NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"settings" jsonb NOT NULL,
	CONSTRAINT "connections_org_id_id_unique" UNIQUE("org_id","id"),
	CONSTRAINT "connections_org_id_provider_external_org_id_unique" UNIQUE("org_id","provider","external_org_id")
);
--> statement-breakpoint
CREATE TABLE "control"."org_lookup" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"key_hash" text NOT NULL,
	"org_id" text NOT NULL,
	"target_id" text NOT NULL,
	"expires_at" timestamp with time zone,
	CONSTRAINT "org_lookup_kind_key_hash_unique" UNIQUE("kind","key_hash")
);
--> statement-breakpoint
CREATE TABLE "app"."webhook_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"provider" text NOT NULL,
	"delivery_id" text NOT NULL,
	"payload" jsonb NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "webhook_events_org_id_id_unique" UNIQUE("org_id","id"),
	CONSTRAINT "webhook_events_org_id_provider_delivery_id_unique" UNIQUE("org_id","provider","delivery_id")
);
