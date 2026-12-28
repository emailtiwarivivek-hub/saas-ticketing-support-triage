import { and, asc, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import { contacts, issueLinks, issues, messages, tickets } from "../db/schema";
import type { Tx } from "../db/tenant";
import { audit } from "./audit";
import { ConflictError } from "./errors";
import { fixMessage } from "./fix-message";
import { replyToTicket, updateTicket } from "./tickets";

/** Completed issues with customers who have not been told. */
export async function listFixes(tx: Tx, orgId: string) {
  const rows = await tx.select({
    issue: { id: issues.id, key: issues.key, url: issues.url, title: issues.title, completedAt: issues.completedAt },
    ticket: { id: tickets.id, number: tickets.number, subject: tickets.subject, status: tickets.status, closed: tickets.externalClosed, name: contacts.name },
  }).from(issues)
    .innerJoin(issueLinks, and(eq(issueLinks.orgId, issues.orgId), eq(issueLinks.issueId, issues.id), isNull(issueLinks.announcedMessageId)))
    .innerJoin(tickets, and(eq(tickets.orgId, issueLinks.orgId), eq(tickets.id, issueLinks.ticketId), isNull(tickets.erasedAt)))
    .innerJoin(contacts, and(eq(contacts.orgId, tickets.orgId), eq(contacts.id, tickets.contactId)))
    .where(and(eq(issues.orgId, orgId), eq(issues.state, "completed"))).orderBy(desc(issues.completedAt), asc(tickets.number));
  return [...Map.groupBy(rows, (r) => r.issue.id).values()].map((group) => ({ ...group[0].issue, tickets: group.map((r) => r.ticket) }));
}

/** Tells each chosen customer separately, after a teammate confirmed that the fix is live. */
export async function sendFixUpdates(tx: Tx, orgId: string, input: {
  issueId: string; releaseNote: string; ticketIds: string[]; userId: string; now: Date;
}): Promise<void> {
  const { issueId, releaseNote, ticketIds, userId, now } = input;
  // The lock makes a second click wait, and then find nobody left to tell.
  const [issue] = await tx.select().from(issues).where(and(eq(issues.orgId, orgId), eq(issues.id, issueId))).for("update");
  if (issue?.state !== "completed" || !releaseNote.trim()) throw new ConflictError();
  const thisIssue = and(eq(issueLinks.orgId, orgId), eq(issueLinks.issueId, issueId), isNull(issueLinks.announcedMessageId));
  const waiting = await tx.select({ ticketId: issueLinks.ticketId, name: contacts.name }).from(issueLinks)
    .innerJoin(tickets, and(eq(tickets.orgId, issueLinks.orgId), eq(tickets.id, issueLinks.ticketId)))
    .innerJoin(contacts, and(eq(contacts.orgId, tickets.orgId), eq(contacts.id, tickets.contactId)))
    .where(and(thisIssue, inArray(issueLinks.ticketId, ticketIds))).orderBy(asc(tickets.number));
  if (!waiting.length || waiting.length !== new Set(ticketIds).size) throw new ConflictError();

  for (const { ticketId, name } of waiting) {
    const [last] = await tx.select({ id: messages.id }).from(messages)
      .where(and(eq(messages.orgId, orgId), eq(messages.ticketId, ticketId), ne(messages.kind, "note"))).orderBy(desc(messages.seq)).limit(1);
    const messageId = await replyToTicket(tx, orgId, { ticketId, userId, bodyText: fixMessage(name, releaseNote), lastSeenMessageId: last.id, now });
    await updateTicket(tx, orgId, ticketId, { status: "solved" }, { type: "user", id: userId }, now, messageId);
    await tx.update(issueLinks).set({ announcedMessageId: messageId }).where(and(thisIssue, eq(issueLinks.ticketId, ticketId)));
    await audit(tx, orgId, ticketId, { type: "user", id: userId }, "fix.announced", { issueId, messageId });
  }
}
