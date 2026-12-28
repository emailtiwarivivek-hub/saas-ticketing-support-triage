alter table app.form_submissions enable row level security;
--> statement-breakpoint
alter table app.form_submissions force row level security;
--> statement-breakpoint
create policy tenant on app.form_submissions
  using (org_id = nullif(current_setting('app.org_id', true), ''))
  with check (org_id = nullif(current_setting('app.org_id', true), ''));
--> statement-breakpoint
grant select, insert, delete on app.form_submissions to support_app;
