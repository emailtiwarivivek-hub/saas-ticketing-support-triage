-- Ticket data: support_app only, limited to one organisation by row-level security.
grant usage on schema app to support_app;
--> statement-breakpoint
do $$
declare t text;
begin
  foreach t in array array['contacts', 'tickets', 'messages', 'attachments', 'ticket_counters', 'inbound_emails', 'audit_events'] loop
    execute format('alter table app.%I enable row level security', t);
    execute format('alter table app.%I force row level security', t);
    execute format($p$create policy tenant on app.%I
      using (org_id = nullif(current_setting('app.org_id', true), ''))
      with check (org_id = nullif(current_setting('app.org_id', true), ''))$p$, t);
    execute format('grant select, insert on app.%I to support_app', t);
  end loop;
end $$;
--> statement-breakpoint
-- audit_events and attachments are never changed after they are written.
grant update on app.contacts, app.tickets, app.messages, app.ticket_counters, app.inbound_emails to support_app;
--> statement-breakpoint
-- Login data: support_system only.
grant usage on schema auth to support_system;
--> statement-breakpoint
grant select, insert, update, delete on all tables in schema auth to support_system;
