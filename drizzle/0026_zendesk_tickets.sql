ALTER TABLE "app"."connections" ADD COLUMN "sync_cursor" text;--> statement-breakpoint
ALTER TABLE "app"."messages" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "app"."messages" ADD COLUMN "external_author" text;--> statement-breakpoint
ALTER TABLE "app"."tickets" ADD COLUMN "source" text DEFAULT 'native' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."tickets" ADD COLUMN "connection_id" uuid;--> statement-breakpoint
ALTER TABLE "app"."tickets" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "app"."tickets" ADD COLUMN "external_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."tickets" ADD COLUMN "external_closed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."tickets" ADD COLUMN "status_from" text;--> statement-breakpoint
ALTER TABLE "app"."tickets" ADD CONSTRAINT "tickets_org_id_connection_id_connections_org_id_id_fk" FOREIGN KEY ("org_id","connection_id") REFERENCES "app"."connections"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."messages" ADD CONSTRAINT "messages_org_id_ticket_id_external_id_unique" UNIQUE("org_id","ticket_id","external_id");--> statement-breakpoint
ALTER TABLE "app"."tickets" ADD CONSTRAINT "tickets_org_id_connection_id_external_id_unique" UNIQUE("org_id","connection_id","external_id");