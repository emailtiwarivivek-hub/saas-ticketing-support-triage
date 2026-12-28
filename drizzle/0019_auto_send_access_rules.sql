alter table app.draft_reviews enable row level security;
--> statement-breakpoint
alter table app.draft_reviews force row level security;
--> statement-breakpoint
create policy tenant on app.draft_reviews
  using (org_id = nullif(current_setting('app.org_id', true), ''))
  with check (org_id = nullif(current_setting('app.org_id', true), ''));
--> statement-breakpoint
grant select, insert, update on app.draft_reviews to support_app;
--> statement-breakpoint
-- Only the owner role can change these.
grant select on control.flags to support_app;
