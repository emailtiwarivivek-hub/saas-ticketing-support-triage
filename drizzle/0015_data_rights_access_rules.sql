alter table app.data_settings enable row level security;
--> statement-breakpoint
alter table app.data_settings force row level security;
--> statement-breakpoint
create policy tenant on app.data_settings
  using (org_id = nullif(current_setting('app.org_id', true), ''))
  with check (org_id = nullif(current_setting('app.org_id', true), ''));
--> statement-breakpoint
grant select, insert, update on app.data_settings to support_app;
--> statement-breakpoint
grant delete on app.attachments, app.handoff_briefs, app.inbound_emails to support_app;
--> statement-breakpoint
grant update on app.handoff_briefs to support_app;
--> statement-breakpoint
-- Deletes the current organisation's rows from every table, including tables added later. The app role cannot delete most rows itself.
create function control.erase_org() returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_org text := nullif(current_setting('app.org_id', true), '');
  t name;
  blocked boolean;
begin
  if v_org is null then raise exception 'no organisation is set'; end if;
  -- Tables that others point at fail at first, and succeed once those are empty.
  for i in 1..20 loop
    blocked := false;
    for t in select tablename from pg_catalog.pg_tables where schemaname = 'app' loop
      begin
        execute format('delete from app.%I where org_id = $1', t) using v_org;
      exception when foreign_key_violation then blocked := true;
      end;
    end loop;
    exit when not blocked;
  end loop;
  if blocked then raise exception 'some rows could not be deleted'; end if;
  delete from control.org_lookup where org_id = v_org;
end $$;
--> statement-breakpoint
revoke execute on function control.erase_org from public;
--> statement-breakpoint
grant execute on function control.erase_org to support_app;
