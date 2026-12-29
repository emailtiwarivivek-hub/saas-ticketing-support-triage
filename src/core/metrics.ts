import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { agentRuns, contacts, draftReviews, drafts, messages, resolutions, tickets, type Outcome } from "../db/schema";
import type { Tx } from "../db/tenant";
import { MINOR_EDIT } from "./edit-ratio";

/** Without a `source`: tickets from everywhere. */
export type Range = { from: Date; to: Date; source?: "native" | "zendesk" };
const chosen = (orgId: string, { source }: Range) => and(eq(tickets.orgId, orgId), source && eq(tickets.source, source));
export const METRICS = {
  created: "New tickets", answered: "New tickets we replied to",
  solved: "Solved", confirmed: "Confirmed by the customer or a connected system", unconfirmed: "No answer from the customer", reopened: "Came back", awaiting: "Waiting for the customer's answer",
  automatic: "Sent by AI alone", unchanged: "Drafts sent unchanged", edited: "Drafts sent with small edits", rewritten: "Drafts sent after larger changes",
} as const;
export type Metric = keyof typeof METRICS;
export type Metrics = {
  counts: Record<Metric, number>;
  /** Confirmed out of all settled. Null while nothing is settled. */
  confirmedRate: number | null; reopenRate: number | null; settled: number;
  medianFirstResponseMinutes: number | null; aiCostUsd: number;
};

const during = (column: SQL, { from, to }: Range) => sql`(${column} >= ${from.toISOString()}::timestamptz and ${column} < ${to.toISOString()}::timestamptz)`;

// Each number is a condition on tickets, so a number and the list behind it cannot disagree.
function conditions(range: Range): Record<Metric, SQL> {
  // Only the newest solution of a ticket counts.
  const latest = (state?: string) => sql`exists (
    select 1 from (select r.state, r.solved_at from ${resolutions} r where r.org_id = ${tickets.orgId} and r.ticket_id = ${tickets.id} order by r.seq desc limit 1) last
    where ${during(sql`last.solved_at`, range)} ${state ? sql`and last.state = ${state}` : sql``})`;
  const draft = (which: SQL) => sql`exists (
    select 1 from ${drafts} d join ${messages} m on m.org_id = d.org_id and m.id = d.sent_message_id
    where d.org_id = ${tickets.orgId} and d.ticket_id = ${tickets.id} and d.status = 'used' and ${during(sql`m.created_at`, range)} and ${which})`;
  const created = during(sql`${tickets.createdAt}`, range);
  return {
    created, answered: sql`(${created} and ${tickets.firstRespondedAt} is not null)`,
    solved: latest(), confirmed: latest("confirmed"), unconfirmed: latest("unconfirmed"), reopened: latest("reopened"), awaiting: latest("awaiting"),
    automatic: draft(sql`m.author_user_id is null`), unchanged: draft(sql`m.author_user_id is not null and d.edit_ratio = 0`), edited: draft(sql`d.edit_ratio > 0 and d.edit_ratio <= ${MINOR_EDIT}::real`), rewritten: draft(sql`d.edit_ratio > ${MINOR_EDIT}::real`),
  };
}

export async function getMetrics(tx: Tx, orgId: string, range: Range): Promise<Metrics> {
  const where = conditions(range), names = Object.keys(METRICS) as Metric[];
  const [row] = await tx.select({
    ...Object.fromEntries(names.map((m) => [m, sql<number>`(count(*) filter (where ${where[m]}))::int`])) as Record<Metric, SQL<number>>,
    median: sql<number | null>`percentile_cont(0.5) within group (order by extract(epoch from ${tickets.firstRespondedAt} - ${tickets.createdAt}) / 60) filter (where ${where.answered})`,
  }).from(tickets).where(chosen(orgId, range));
  const [{ cost }] = await tx.select({ cost: sql<string>`coalesce(sum(${agentRuns.costUsd}), 0)` }).from(agentRuns)
    .leftJoin(tickets, and(eq(tickets.orgId, agentRuns.orgId), eq(tickets.id, agentRuns.ticketId)))
    .where(and(eq(agentRuns.orgId, orgId), during(sql`${agentRuns.createdAt}`, range), range.source && eq(tickets.source, range.source)));
  const { median, ...counts } = row, settled = counts.confirmed + counts.unconfirmed + counts.reopened;
  return {
    counts, settled, confirmedRate: settled ? counts.confirmed / settled : null, reopenRate: settled ? counts.reopened / settled : null,
    medianFirstResponseMinutes: median === null ? null : Number(median), aiCostUsd: Number(cost),
  };
}

const LIST_LIMIT = 500;
/** The tickets behind one number, newest first. */
export const listMetricTickets = (tx: Tx, orgId: string, range: Range, metric: Metric) =>
  tx.select({ number: tickets.number, subject: tickets.subject, status: tickets.status, name: contacts.name, erasedAt: tickets.erasedAt }).from(tickets)
    .innerJoin(contacts, and(eq(contacts.orgId, tickets.orgId), eq(contacts.id, tickets.contactId)))
    .where(and(chosen(orgId, range), conditions(range)[metric])).orderBy(desc(tickets.number)).limit(LIST_LIMIT);

/** One line for each ticket created or solved in the range. Holds nothing a customer wrote. */
export async function exportCsv(tx: Tx, orgId: string, range: Range): Promise<string> {
  const where = conditions(range);
  const rows = await tx.select({
    ticket: tickets.number, source: tickets.source, type: tickets.type, priority: tickets.priority, status: tickets.status, created: tickets.createdAt, first_reply: tickets.firstRespondedAt,
    resolution: sql<string | null>`last.state`, evidence: sql<string | null>`last.evidence`, handled_by: sql<string | null>`last.handled_by`,
    solved: sql<string | null>`to_char(last.solved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`,
    ai_cost_usd: sql<string>`(select coalesce(sum(a.cost_usd), 0) from ${agentRuns} a where a.org_id = ${tickets.orgId} and a.ticket_id = ${tickets.id})`,
  }).from(tickets).leftJoin(sql`lateral (select * from ${resolutions} r where r.org_id = ${tickets.orgId} and r.ticket_id = ${tickets.id} order by r.seq desc limit 1) last`, sql`true`)
    .where(and(chosen(orgId, range), sql`(${where.created} or ${where.solved})`)).orderBy(tickets.number);
  const columns = ["ticket", "source", "type", "priority", "status", "created", "first_reply", "resolution", "evidence", "handled_by", "solved", "ai_cost_usd"] as const;
  return [columns.join(","), ...rows.map((r) => columns.map((c) => { const v = r[c]; return v instanceof Date ? v.toISOString() : v ?? ""; }).join(","))].join("\r\n") + "\r\n";
}

/** The agent's drafts beside what was really sent, first those that must be reviewed. For admins. */
export async function compareDrafts(tx: Tx, orgId: string) {
  const { rows } = await tx.execute<{ id: string; number: number; subject: string; type: string | null; draft: string; status: string; sent: string | null; claims: { text: string; supported: boolean }[];
    automatic: boolean; review_due: boolean; outcome: Outcome | null; critical: boolean | null }>(sql`
    select d.id, t.number, t.subject, t.type, d.body as draft, d.status, d.checks->'claims' as claims,
      coalesce(s.author_user_id is null and s.id is not null, false) as automatic, d.sampled and r.id is null as review_due, r.outcome, r.critical, (
      select m.body_text from ${messages} m where m.org_id = d.org_id and m.ticket_id = d.ticket_id and m.kind = 'reply' and not m.is_automated
        and m.seq > (select q.seq from ${messages} q where q.org_id = d.org_id and q.id = d.message_id) order by m.seq limit 1) as sent
    from ${drafts} d join ${tickets} t on t.org_id = d.org_id and t.id = d.ticket_id
      left join ${messages} s on s.org_id = d.org_id and s.id = d.sent_message_id
      left join ${draftReviews} r on r.org_id = d.org_id and r.draft_id = d.id
    where d.org_id = ${orgId} and t.erased_at is null order by d.sampled and r.id is null desc, d.created_at desc limit 50`);
  return rows;
}
