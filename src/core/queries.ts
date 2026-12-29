import { and, asc, desc, eq, inArray, isNull, not, sql, type SQL } from "drizzle-orm";
import type { Check } from "../agent/check";
import type { HandoffBrief } from "../agent/handoff";
import type { Citation } from "../agent/investigate";
import { attachments, connections, contacts, drafts, handoffBriefs, issueLinks, issues, messages, tickets, triageResults } from "../db/schema";
import type { Tx } from "../db/tenant";
import type { EscalationReason } from "../packs/types";
import { accessFor } from "./access";
import { getMode } from "./autonomy";
import { showEmail } from "./mirror";
import { openProposals } from "./actions";
import { requesterOf } from "./requester";
import { latestResolution } from "./resolution";
import { listTicketOrders } from "./shopper";
import type { Priority, Status } from "./types";

export type TicketRow = {
  number: number; subject: string; contactName: string; contactEmail: string; status: Status; priority: Priority;
  source: "native" | "zendesk"; assigneeId: string | null; aiState: "unavailable" | null; dueKind: "Reply" | "Resolution"; dueAt: Date | null;
};
export type TicketDetail = NonNullable<Awaited<ReturnType<typeof getTicket>>>;

const PAGE = 50;
const byContact = and(eq(contacts.orgId, tickets.orgId), eq(contacts.id, tickets.contactId));
const nextDue = sql`case when ${tickets.firstRespondedAt} is null then ${tickets.firstResponseDueAt} else ${tickets.resolutionDueAt} end`;
// Tickets without a running clock come last, newest first.
const sortKey = sql`case when ${tickets.pausedAt} is null and ${tickets.source} = 'native' then ${nextDue} else 'infinity' end`;

export async function listTickets(tx: Tx, orgId: string, filter: {
  view: "mine" | "unassigned" | "all"; status?: Status; userId: string; cursor?: string;
}): Promise<{ items: TicketRow[]; nextCursor: string | null }> {
  const where: (SQL | undefined)[] = [eq(tickets.orgId, orgId), isNull(tickets.erasedAt)];
  if (filter.view === "mine") where.push(eq(tickets.assigneeId, filter.userId));
  if (filter.view === "unassigned") where.push(isNull(tickets.assigneeId));
  if (filter.status) where.push(eq(tickets.status, filter.status));
  const cursor = /^(infinity|\d{1,17}(?:\.\d{1,6})?)_(\d{1,9})$/.exec(filter.cursor ?? "");
  if (cursor) {
    const due = cursor[1] === "infinity" ? sql`'infinity'::timestamptz` : sql`to_timestamp(${cursor[1]}::numeric)`;
    where.push(sql`(${sortKey} > ${due} or (${sortKey} = ${due} and ${tickets.number} < ${Number(cursor[2])}))`);
  }
  const rows = await tx.select({
    number: tickets.number, subject: tickets.subject, contactName: contacts.name, contactEmail: contacts.email,
    status: tickets.status, source: tickets.source, priority: tickets.priority, assigneeId: tickets.assigneeId, aiState: tickets.aiState, pausedAt: tickets.pausedAt,
    firstRespondedAt: tickets.firstRespondedAt, firstResponseDueAt: tickets.firstResponseDueAt,
    resolutionDueAt: tickets.resolutionDueAt,
    key: sql<string>`lower(extract(epoch from ${sortKey})::text)`,
  }).from(tickets).innerJoin(contacts, byContact).where(and(...where))
    .orderBy(asc(sortKey), desc(tickets.number)).limit(PAGE + 1);

  const page = rows.slice(0, PAGE), last = page.at(-1);
  return {
    items: page.map((t) => ({
      number: t.number, subject: t.subject, contactName: t.contactName, contactEmail: showEmail(t.contactEmail),
      source: t.source, status: t.status, priority: t.priority, assigneeId: t.assigneeId, aiState: t.aiState,
      dueKind: t.firstRespondedAt ? "Resolution" : "Reply",
      dueAt: t.pausedAt || t.source !== "native" ? null : t.firstRespondedAt ? t.resolutionDueAt : t.firstResponseDueAt,
    })),
    nextCursor: rows.length > PAGE && last ? `${last.key}_${last.number}` : null,
  };
}

export async function getTicket(tx: Tx, orgId: string, number: number) {
  const [row] = await tx.select({ ticket: tickets, contact: { name: contacts.name, email: contacts.email }, zendesk: connections.externalOrgId })
    .from(tickets).innerJoin(contacts, byContact)
    .leftJoin(connections, and(eq(connections.orgId, tickets.orgId), eq(connections.id, tickets.connectionId))).where(and(eq(tickets.orgId, orgId), eq(tickets.number, number), isNull(tickets.erasedAt)));
  if (!row) return null;
  const inTicket = and(eq(messages.orgId, orgId), eq(messages.ticketId, row.ticket.id));
  const thread = await tx.select({
    id: messages.id, kind: messages.kind, authorUserId: messages.authorUserId, contactName: contacts.name,
    bodyText: messages.bodyText, isAutomated: messages.isAutomated, delivery: messages.delivery, externalAuthor: messages.externalAuthor, createdAt: messages.createdAt,
  }).from(messages).leftJoin(contacts, and(eq(contacts.orgId, messages.orgId), eq(contacts.id, messages.contactId)))
    // What we wrote for people who work in Zendesk is shown here in other ways.
    .where(and(inTicket, not(and(eq(messages.kind, "note"), messages.isAutomated)!))).orderBy(asc(messages.seq));
  const files = await tx.select({
    id: attachments.id, messageId: attachments.messageId, filename: attachments.filename, sizeBytes: attachments.sizeBytes,
  }).from(attachments).innerJoin(messages, and(eq(messages.orgId, attachments.orgId), eq(messages.id, attachments.messageId)))
    .where(inTicket).orderBy(asc(attachments.createdAt));
  const newest = <T extends typeof drafts | typeof handoffBriefs | typeof triageResults>(t: T) =>
    and(eq(t.orgId, orgId), eq(t.ticketId, row.ticket.id));
  const [draft] = await tx.select({
    id: drafts.id, body: drafts.body, status: drafts.status, autoSendAt: drafts.autoSendAt,
    citations: sql<(Citation & { label: string })[]>`${drafts.citations}`, checks: sql<Check>`${drafts.checks}`,
  }).from(drafts).where(and(newest(drafts), inArray(drafts.status, ["ready", "blocked"]))).orderBy(desc(drafts.createdAt)).limit(1);
  const [brief] = await tx.select({ messageId: handoffBriefs.messageId, content: sql<HandoffBrief>`${handoffBriefs.content}` })
    .from(handoffBriefs).where(newest(handoffBriefs)).orderBy(desc(handoffBriefs.createdAt)).limit(1);
  const [triage] = await tx.select({ messageId: triageResults.messageId, reasons: triageResults.escalationReasons })
    .from(triageResults).where(newest(triageResults)).orderBy(desc(triageResults.createdAt)).limit(1);
  const proposals = await openProposals(tx, orgId, row.ticket.id);
  const linked = await tx.select({ id: issues.id, key: issues.key, url: issues.url, title: issues.title, state: issues.state }).from(issueLinks)
    .innerJoin(issues, and(eq(issues.orgId, issueLinks.orgId), eq(issues.id, issueLinks.issueId)))
    .where(and(eq(issueLinks.orgId, orgId), eq(issueLinks.ticketId, row.ticket.id)));
  const resolution = await latestResolution(tx, orgId, row.ticket.id);
  return {
    ...row.ticket, resolution: resolution?.state ?? null, contact: { ...row.contact, email: showEmail(row.contact.email) },
    zendeskUrl: row.zendesk && row.ticket.externalId ? `https://${row.zendesk}.zendesk.com/agent/tickets/${row.ticket.externalId}` : null,
    access: await accessFor(tx, orgId, row.ticket.id), requester: await requesterOf(tx, orgId, row.ticket.id),
    orders: (await listTicketOrders(tx, orgId, row.ticket.id)).map((o) => ({ name: o.orderName, exists: o.externalOrderId !== null, problem: o.problem,
      state: o.verifiedBy ? "confirmed" as const : o.deniedAt ? "denied" as const : "asked" as const })),
    proposals, issues: linked,
    // In shadow mode drafts are only for the comparison page.
    draft: draft && await getMode(tx, orgId, row.ticket.type) !== "shadow" ? draft : null, brief: brief?.content ?? null, escalationReasons: (triage?.reasons ?? []) as EscalationReason[],
    messages: thread.map((m) => ({ ...m, attachments: files.filter((f) => f.messageId === m.id) })),
  };
}
