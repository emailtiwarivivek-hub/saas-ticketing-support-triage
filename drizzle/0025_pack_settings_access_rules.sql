alter table app.pack_settings enable row level security;
--> statement-breakpoint
alter table app.pack_settings force row level security;
--> statement-breakpoint
create policy tenant on app.pack_settings
  using (org_id = nullif(current_setting('app.org_id', true), ''))
  with check (org_id = nullif(current_setting('app.org_id', true), ''));
--> statement-breakpoint
grant select, insert, update on app.pack_settings to support_app;
