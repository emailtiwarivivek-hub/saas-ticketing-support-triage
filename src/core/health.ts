import { sql } from "drizzle-orm";
import { organization } from "../db/auth-schema";
import { systemDb } from "../db/client";
import { withTenant } from "../db/tenant";
import { env } from "../env";

export type Problem = "worker-down" | "jobs-waiting" | "inbound-email" | "replies-unknown" | "model-failures" | "ai-limit";
/** Below this, one failed call would look like an outage. */
const MIN_MODEL_CALLS = 10;

/** What an operator must look at now, across all organisations. Names only, so the answer can be public. */
export async function findProblems(): Promise<Problem[]> {
  const { rows: [queue] } = await systemDb.execute<{ alive: boolean; waiting: boolean; spent: number }>(sql`select
    -- Only the worker supervises. pg-boss writes its heartbeat every 30 seconds.
    exists (select 1 from pgboss.instance where supervise and stopped_on is null and heartbeat_on > now() - interval '2 minutes') as alive,
    exists (select 1 from pgboss.job where state in ('created', 'retry') and start_after < now() - interval '5 minutes') as waiting,
    coalesce((select usd::float from control.total_spend where month = to_char(now() at time zone 'UTC', 'YYYY-MM')), 0) as spent`);

  const total = { inbound: 0, unknown: 0, calls: 0, failed: 0 };
  // shortcut: one short query per organisation, move the counts to a scheduled job at about 500 organisations
  for (const { id } of await systemDb.select({ id: organization.id }).from(organization)) {
    const { rows: [mine] } = await withTenant(id, (tx) => tx.execute<typeof total>(sql`select
      (select count(*)::int from app.inbound_emails where org_id = ${id} and processed_at is null
        and created_at between now() - interval '1 day' and now() - interval '5 minutes') as inbound,
      (select count(*)::int from app.messages where org_id = ${id} and delivery = 'unknown' and created_at > now() - interval '1 day') as unknown,
      count(*)::int as calls, (count(*) filter (where outcome <> 'ok'))::int as failed
      from app.agent_runs where org_id = ${id} and created_at > now() - interval '1 hour'`));
    for (const key of Object.keys(total) as (keyof typeof total)[]) total[key] += mine[key];
  }

  const found: Record<Problem, boolean> = {
    "worker-down": !queue.alive,
    "jobs-waiting": queue.waiting,
    "inbound-email": total.inbound > 0,
    "replies-unknown": total.unknown > 0,
    "model-failures": total.calls >= MIN_MODEL_CALLS && total.failed / total.calls > 0.1,
    "ai-limit": queue.spent >= env.AI_MONTHLY_LIMIT_USD * 0.8,
  };
  return (Object.keys(found) as Problem[]).filter((p) => found[p]);
}
