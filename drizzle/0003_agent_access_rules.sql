do $$
declare t text;
begin
  foreach t in array array['accounts', 'knowledge_docs', 'knowledge_chunks', 'agent_runs', 'triage_results', 'drafts', 'handoff_briefs'] loop
    execute format('alter table app.%I enable row level security', t);
    execute format('alter table app.%I force row level security', t);
    execute format($p$create policy tenant on app.%I
      using (org_id = nullif(current_setting('app.org_id', true), ''))
      with check (org_id = nullif(current_setting('app.org_id', true), ''))$p$, t);
    execute format('grant select, insert on app.%I to support_app', t);
  end loop;
end $$;
--> statement-breakpoint
grant update on app.accounts, app.knowledge_docs, app.triage_results, app.drafts to support_app;
--> statement-breakpoint
grant delete on app.knowledge_docs, app.knowledge_chunks to support_app;
