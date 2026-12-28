do $$
declare t text;
begin
  foreach t in array array['budgets', 'spend_reservations'] loop
    execute format('alter table app.%I enable row level security', t);
    execute format('alter table app.%I force row level security', t);
    execute format($p$create policy tenant on app.%I
      using (org_id = nullif(current_setting('app.org_id', true), ''))
      with check (org_id = nullif(current_setting('app.org_id', true), ''))$p$, t);
  end loop;
end $$;
--> statement-breakpoint
grant select, insert, update on app.budgets to support_app;
--> statement-breakpoint
grant select, insert, delete on app.spend_reservations to support_app;
