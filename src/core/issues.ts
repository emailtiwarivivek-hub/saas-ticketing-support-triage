import { and, eq, inArray, sql } from "drizzle-orm";
import type { ExternalIssue, IssueTracker } from "../connectors/issue-tracker";
import { actionProposals, issueLinks, issues, tickets } from "../db/schema";
import { withTenant, type Tx } from "../db/tenant";
import { enqueue } from "../worker/queue";

const MAX_CANDIDATES = 8;

export async function saveLink(tx: Tx, orgId: string, ticketId: string, connectionId: string, issue: ExternalIssue): Promise<void> {
  const completedAt = issue.state === "completed" ? new Date() : null;
  const [{ id: issueId }] = await tx.insert(issues).values({ orgId, connectionId, ...issue, completedAt })
    .onConflictDoUpdate({ target: [issues.orgId, issues.connectionId, issues.externalId], set: {
      key: issue.key, url: issue.url, title: issue.title, state: issue.state,
      completedAt: completedAt && sql`coalesce(${issues.completedAt}, ${completedAt.toISOString()}::timestamptz)`,
    } })
    .returning({ id: issues.id });
  await tx.insert(issueLinks).values({ orgId, issueId, ticketId }).onConflictDoNothing();
  await enqueue(tx, "issue-count", { orgId, issueId });
}

/** Open issues that might be the same defect: first those other tickets here are linked to, then the tracker's own search. */
export async function candidateIssues(orgId: string, tracker: IssueTracker, ticketText: string): Promise<ExternalIssue[]> {
  const words = ticketText.replaceAll("\0", " ").toWellFormed().slice(0, 500);
  const { rows: known } = await withTenant(orgId, (tx) => tx.execute<ExternalIssue>(sql`
    with q as (select replace(plainto_tsquery('english', ${words})::text, '&', '|')::tsquery as q),
    linked as (
      select i.external_id as "externalId", i.key, i.url, i.title, i.state,
        to_tsvector('english', i.title || ' ' || string_agg(t.subject, ' ')) as search
      from ${issues} i join ${issueLinks} l on l.org_id = i.org_id and l.issue_id = i.id
      join ${tickets} t on t.org_id = l.org_id and t.id = l.ticket_id
      where i.org_id = ${orgId} and i.connection_id = ${tracker.connectionId} and i.state = 'open' group by i.id
    )
    select "externalId", key, url, title, state from linked, q where search @@ q.q order by ts_rank_cd(search, q.q) desc limit ${MAX_CANDIDATES}`));
  const found = (await tracker.search(words.slice(0, 200))).filter((i) => i.state === "open");
  return [...new Map([...known, ...found].map((i) => [i.externalId, i])).values()].slice(0, MAX_CANDIDATES);
}

export async function hasIssueOrProposal(tx: Tx, orgId: string, ticketId: string): Promise<boolean> {
  const links = await tx.select({ id: issueLinks.id }).from(issueLinks).where(and(eq(issueLinks.orgId, orgId), eq(issueLinks.ticketId, ticketId)));
  const open = await tx.select({ id: actionProposals.id }).from(actionProposals).where(and(eq(actionProposals.orgId, orgId),
    eq(actionProposals.ticketId, ticketId), inArray(actionProposals.status, ["proposed", "approved", "running", "unknown"])));
  return links.length + open.length > 0;
}
