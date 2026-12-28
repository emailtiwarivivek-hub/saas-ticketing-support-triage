CREATE TABLE "app"."resolutions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seq" integer GENERATED ALWAYS AS IDENTITY (sequence name "app"."resolutions_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"ticket_id" uuid NOT NULL,
	"state" text DEFAULT 'awaiting' NOT NULL,
	"evidence" text,
	"handled_by" text NOT NULL,
	"solved_at" timestamp with time zone NOT NULL,
	"settled_at" timestamp with time zone,
	"request_message_id" uuid,
	CONSTRAINT "resolutions_org_id_id_unique" UNIQUE("org_id","id")
);
--> statement-breakpoint
ALTER TABLE "app"."resolutions" ADD CONSTRAINT "resolutions_org_id_ticket_id_tickets_org_id_id_fk" FOREIGN KEY ("org_id","ticket_id") REFERENCES "app"."tickets"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."resolutions" ADD CONSTRAINT "resolutions_org_id_request_message_id_messages_org_id_id_fk" FOREIGN KEY ("org_id","request_message_id") REFERENCES "app"."messages"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "resolutions_org_id_ticket_id_seq_index" ON "app"."resolutions" USING btree ("org_id","ticket_id","seq");--> statement-breakpoint
CREATE INDEX "resolutions_org_id_solved_at_index" ON "app"."resolutions" USING btree ("org_id","solved_at");--> statement-breakpoint
CREATE INDEX "resolutions_org_id_request_message_id_index" ON "app"."resolutions" USING btree ("org_id","request_message_id");