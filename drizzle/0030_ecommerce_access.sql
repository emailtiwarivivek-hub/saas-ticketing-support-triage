alter table app.ticket_orders enable row level security;
--> statement-breakpoint
alter table app.ticket_orders force row level security;
--> statement-breakpoint
create policy tenant on app.ticket_orders
  using (org_id = nullif(current_setting('app.org_id', true), ''))
  with check (org_id = nullif(current_setting('app.org_id', true), ''));
--> statement-breakpoint
grant select, insert, update, delete on app.ticket_orders to support_app;
--> statement-breakpoint
alter table app.refund_limits enable row level security;
--> statement-breakpoint
alter table app.refund_limits force row level security;
--> statement-breakpoint
create policy tenant on app.refund_limits
  using (org_id = nullif(current_setting('app.org_id', true), ''))
  with check (org_id = nullif(current_setting('app.org_id', true), ''));
--> statement-breakpoint
grant select, insert, update, delete on app.refund_limits to support_app;
--> statement-breakpoint
alter table app.return_policies enable row level security;
--> statement-breakpoint
alter table app.return_policies force row level security;
--> statement-breakpoint
create policy tenant on app.return_policies
  using (org_id = nullif(current_setting('app.org_id', true), ''))
  with check (org_id = nullif(current_setting('app.org_id', true), ''));
--> statement-breakpoint
grant select, insert, update, delete on app.return_policies to support_app;
