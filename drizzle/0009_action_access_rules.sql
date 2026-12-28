do $$
declare t text;
begin
  foreach t in array array['action_proposals', 'issues', 'issue_links'] loop
    execute format('alter table app.%I enable row level security', t);
    execute format('alter table app.%I force row level security', t);
    execute format($p$create policy tenant on app.%I
      using (org_id = nullif(current_setting('app.org_id', true), ''))
      with check (org_id = nullif(current_setting('app.org_id', true), ''))$p$, t);
    execute format('grant select, insert, update on app.%I to support_app', t);
  end loop;
end $$;
