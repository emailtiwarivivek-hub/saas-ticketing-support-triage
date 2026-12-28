do $$
declare t text;
begin
  foreach t in array array['connections', 'webhook_events'] loop
    execute format('alter table app.%I enable row level security', t);
    execute format('alter table app.%I force row level security', t);
    execute format($p$create policy tenant on app.%I
      using (org_id = nullif(current_setting('app.org_id', true), ''))
      with check (org_id = nullif(current_setting('app.org_id', true), ''))$p$, t);
    execute format('grant select, insert, update on app.%I to support_app', t);
  end loop;
end $$;
--> statement-breakpoint
-- support_app adds and removes its own organisation's keys but cannot read them. Only support_system finds an organisation by key.
grant usage on schema control to support_app, support_system;
--> statement-breakpoint
alter table control.org_lookup enable row level security;
--> statement-breakpoint
alter table control.org_lookup force row level security;
--> statement-breakpoint
create policy tenant on control.org_lookup
  using (org_id = nullif(current_setting('app.org_id', true), ''))
  with check (org_id = nullif(current_setting('app.org_id', true), ''));
--> statement-breakpoint
create policy find on control.org_lookup for select to support_system using (true);
--> statement-breakpoint
grant insert on control.org_lookup to support_app;
--> statement-breakpoint
grant select on control.org_lookup to support_system;
--> statement-breakpoint
-- Runs as the owner, still limited to the current organisation by the policy above. Also clears expired keys.
create function control.take_lookup(p_kind text, p_key_hash text) returns text
language sql security definer set search_path = '' as $$
  with gone as (
    delete from control.org_lookup
    where (kind = p_kind and key_hash = p_key_hash) or expires_at < now()
    returning kind, key_hash, target_id, expires_at
  )
  select target_id from gone where kind = p_kind and key_hash = p_key_hash and (expires_at is null or expires_at >= now())
$$;
--> statement-breakpoint
revoke execute on function control.take_lookup from public;
--> statement-breakpoint
grant execute on function control.take_lookup to support_app;
