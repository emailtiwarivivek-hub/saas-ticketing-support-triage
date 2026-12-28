alter table app.resolutions enable row level security;
--> statement-breakpoint
alter table app.resolutions force row level security;
--> statement-breakpoint
create policy tenant on app.resolutions
  using (org_id = nullif(current_setting('app.org_id', true), ''))
  with check (org_id = nullif(current_setting('app.org_id', true), ''));
--> statement-breakpoint
grant select, insert, update on app.resolutions to support_app;
