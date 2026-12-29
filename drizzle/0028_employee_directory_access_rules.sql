alter table app.employees enable row level security;
--> statement-breakpoint
alter table app.employees force row level security;
--> statement-breakpoint
create policy tenant on app.employees
  using (org_id = nullif(current_setting('app.org_id', true), ''))
  with check (org_id = nullif(current_setting('app.org_id', true), ''));
--> statement-breakpoint
grant select, insert, update, delete on app.employees to support_app;

--> statement-breakpoint
alter table app.systems enable row level security;
--> statement-breakpoint
alter table app.systems force row level security;
--> statement-breakpoint
create policy tenant on app.systems
  using (org_id = nullif(current_setting('app.org_id', true), ''))
  with check (org_id = nullif(current_setting('app.org_id', true), ''));
--> statement-breakpoint
grant select, insert, update, delete on app.systems to support_app;

--> statement-breakpoint
alter table app.access_requests enable row level security;
--> statement-breakpoint
alter table app.access_requests force row level security;
--> statement-breakpoint
create policy tenant on app.access_requests
  using (org_id = nullif(current_setting('app.org_id', true), ''))
  with check (org_id = nullif(current_setting('app.org_id', true), ''));
--> statement-breakpoint
grant select, insert, update, delete on app.access_requests to support_app;

--> statement-breakpoint
alter table app.approvals enable row level security;
--> statement-breakpoint
alter table app.approvals force row level security;
--> statement-breakpoint
create policy tenant on app.approvals
  using (org_id = nullif(current_setting('app.org_id', true), ''))
  with check (org_id = nullif(current_setting('app.org_id', true), ''));
--> statement-breakpoint
grant select, insert, update, delete on app.approvals to support_app;

--> statement-breakpoint
alter table app.confirmations enable row level security;
--> statement-breakpoint
alter table app.confirmations force row level security;
--> statement-breakpoint
create policy tenant on app.confirmations
  using (org_id = nullif(current_setting('app.org_id', true), ''))
  with check (org_id = nullif(current_setting('app.org_id', true), ''));
--> statement-breakpoint
grant select, insert, update, delete on app.confirmations to support_app;

