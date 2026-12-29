import { randomBytes } from "node:crypto";
import { and, desc, eq, gt, inArray, isNotNull, ne, not, sql } from "drizzle-orm";
import { isMember } from "../auth/orgs";
import { accounts, attachments, auditEvents, contacts, drafts, messages, ticketCounters, tickets, triageResults } from "../db/schema";
import type { Tx } from "../db/tenant";
import { enqueue } from "../worker/queue";
import { deliver } from "./deliver";
import { recordUse } from "./autonomy";
import { editRatio } from "./edit-ratio";
import { AI_NOTICE, AUTO_NOTICE } from "./ai-notice";
import { audit, type Actor } from "./audit";
import { ConflictError, NotFoundError } from "./errors";
import { maskSecrets } from "./mask";
import { mayBeThanks, recordResolution, startResolution } from "./resolution";
import { applyStatus, changePriority, startSla, type SlaState } from "./sla";
import { nextStatus } from "./status";
import { PRIORITIES, type Priority, type Status } from "./types";

export type NewAttachment = { filename: string; contentType: string; content: Buffer };
export type NewMessage = {
  bodyText: string; emailMessageId: string | null; isAutomated: boolean; attachments: NewAttachment[];
};
type Ticket = typeof tickets.$inferSelect;

export async function createTicket(tx: Tx, orgId: string, input: {
  contactEmail: string; contactName: string; subject: string; message: NewMessage; now: Date;
}): Promise<{ ticketId: string; messageId: string }> {
  const { now } = input;
  const contactId = await saveContact(tx, orgId, input.contactEmail, input.contactName);
  const { id: ticketId, number, ...sla } = await insertTicket(tx, orgId, { subject: maskSecrets(input.subject), contactId, status: "new", now });
  const messageId = await saveCustomerMessage(tx, orgId, ticketId, contactId, input.message, now);
  await enqueue(tx, "sla-check", { orgId, ticketId, kind: "first_response" }, { startAfter: sla.firstResponseDueAt });
  await enqueue(tx, "sla-check", { orgId, ticketId, kind: "resolution" }, { startAfter: sla.resolutionDueAt });
  await audit(tx, orgId, ticketId, { type: "contact", id: contactId }, "ticket.created", { number, messageId });
  return { ticketId, messageId };
}

export async function insertTicket(tx: Tx, orgId: string, { now, ...values }: { now: Date; subject: string; contactId: string; status: Status }
  & Partial<Pick<Ticket, "source" | "connectionId" | "externalId" | "solvedAt">>): Promise<Ticket> {
  const [{ number }] = await tx.insert(ticketCounters).values({ orgId, lastNumber: 1 })
    .onConflictDoUpdate({ target: ticketCounters.orgId, set: { lastNumber: sql`${ticketCounters.lastNumber} + 1` } })
    .returning({ number: ticketCounters.lastNumber });
  const [ticket] = await tx.insert(tickets).values({
    orgId, number, priority: "normal",
    // Lowercase hex, since mail systems may change letter case.
    replyToken: randomBytes(16).toString("hex"),
    ...startSla("normal", now), createdAt: now, updatedAt: now, ...values,
  }).returning();
  return ticket;
}

export async function addCustomerMessage(
  tx: Tx, orgId: string, ticketId: string, contactEmail: string, m: NewMessage, now: Date,
): Promise<string> {
  const ticket = await lockTicket(tx, orgId, ticketId);
  const contactId = await saveContact(tx, orgId, contactEmail, contactEmail);
  if (!m.isAutomated) await supersedeDrafts(tx, orgId, ticketId);
  // A short thank-you does not reopen the ticket by itself. The check reopens it unless thanks is all it says.
  const thanks = ticket.status === "solved" && !m.isAutomated && !m.attachments.length && mayBeThanks(m.bodyText);
  const messageId = await saveCustomerMessage(tx, orgId, ticketId, contactId, m, now, thanks ? "check-thanks" : "run-agent");
  const status = nextStatus(ticket.status, m.isAutomated ? "automated_message" : thanks ? "customer_confirmation" : "customer_message");
  await saveChanges(tx, ticket, { status, sla: applyStatus(ticket, status, now) }, now);
  await audit(tx, orgId, ticketId, { type: "contact", id: contactId }, "message.received",
    { messageId, automated: m.isAutomated, ...changed("status", ticket.status, status) });
  return messageId;
}

/** After a message that looked like thanks turned out to be more: reopens the ticket and starts the agent. */
export async function reopenForMessage(tx: Tx, orgId: string, ticketId: string, messageId: string, now: Date): Promise<void> {
  const ticket = await lockTicket(tx, orgId, ticketId);
  if (ticket.status === "solved") await updateTicket(tx, orgId, ticketId, { status: "open" }, { type: "system", id: null }, now);
  await enqueue(tx, "run-agent", { orgId, ticketId, messageId });
}

export async function replyToTicket(tx: Tx, orgId: string, input: {
  ticketId: string; bodyText: string; lastSeenMessageId: string; now: Date;
  /** Null when the agent sends its own draft. */
  userId: string | null;
  /** The draft this reply began as, if any. */
  draftId?: string; aiNotice?: boolean;
}): Promise<string> {
  const { ticketId, userId, now, draftId } = input;
  const ticket = await lockTicket(tx, orgId, ticketId);
  const inTicket = and(eq(messages.orgId, orgId), eq(messages.ticketId, ticketId));
  const [seen] = await tx.select({ seq: messages.seq }).from(messages)
    .where(and(inTicket, eq(messages.id, input.lastSeenMessageId)));
  // A colleague's note, or a fixed text from us, does not change what the customer should be told; anything else might.
  const newer = seen && await tx.select({ id: messages.id }).from(messages)
    .where(and(inTicket, gt(messages.seq, seen.seq), ne(messages.kind, "note"), not(and(eq(messages.kind, "reply"), messages.isAutomated)!))).limit(1);
  if (!newer || newer.length) throw new ConflictError();
  if (ticket.externalClosed) throw new ConflictError();

  const [{ id: messageId }] = await tx.insert(messages).values({
    orgId, ticketId, kind: "reply", authorUserId: userId, delivery: "queued", createdAt: now,
    bodyText: !userId ? `${input.bodyText}\n\n${AUTO_NOTICE}` : draftId && input.aiNotice ? `${input.bodyText}\n\n${AI_NOTICE}` : input.bodyText,
  }).returning({ id: messages.id });
  const status = nextStatus(ticket.status, "agent_reply");
  const sla = applyStatus({ ...ticket, firstRespondedAt: ticket.firstRespondedAt ?? now }, status, now);
  await saveChanges(tx, ticket, { status, sla, withReply: true }, now);
  await supersedeDrafts(tx, orgId, ticketId);
  if (draftId) {
    const thisDraft = and(eq(drafts.orgId, orgId), eq(drafts.ticketId, ticketId), eq(drafts.id, draftId), ne(drafts.status, "used"));
    const [draft] = await tx.select({ body: drafts.body }).from(drafts).where(thisDraft);
    if (draft) {
      const ratio = editRatio(draft.body, input.bodyText);
      await tx.update(drafts).set({ status: "used", editRatio: ratio, sentMessageId: messageId }).where(thisDraft);
      if (userId) await recordUse(tx, orgId, draftId, userId, ratio);
    }
  }
  await deliver(tx, ticket, messageId);
  await audit(tx, orgId, ticketId, userId ? { type: "user", id: userId } : { type: "system", id: "agent" }, "reply.added",
    { messageId, ...(draftId && { draftId }), ...changed("status", ticket.status, status) });
  return messageId;
}

export async function discardDraft(tx: Tx, orgId: string, draftId: string, userId: string): Promise<void> {
  const [draft] = await tx.update(drafts).set({ status: "discarded", autoSendAt: null })
    .where(and(eq(drafts.orgId, orgId), eq(drafts.id, draftId), inArray(drafts.status, ["ready", "blocked"])))
    .returning({ ticketId: drafts.ticketId });
  if (!draft) throw new ConflictError();
  await recordUse(tx, orgId, draftId, userId, null);
  await audit(tx, orgId, draft.ticketId, { type: "user", id: userId }, "draft.discarded", { draftId });
}

export async function addNote(tx: Tx, orgId: string, input: {
  ticketId: string; userId: string; bodyText: string; now: Date;
}): Promise<string> {
  const ticket = await lockTicket(tx, orgId, input.ticketId), elsewhere = ticket.source !== "native" && !ticket.externalClosed;
  const [{ id: messageId }] = await tx.insert(messages).values({
    orgId, ticketId: input.ticketId, kind: "note", authorUserId: input.userId, bodyText: input.bodyText, createdAt: input.now,
    delivery: elsewhere ? "queued" : "none",
  }).returning({ id: messages.id });
  if (elsewhere) await deliver(tx, ticket, messageId);
  await audit(tx, orgId, input.ticketId, { type: "user", id: input.userId }, "note.added", { messageId });
  return messageId;
}

export async function updateTicket(
  tx: Tx, orgId: string, ticketId: string,
  change: { status?: Status; priority?: Priority; assigneeId?: string | null; type?: string | null }, actor: Actor, now: Date,
  /** A message just written that already asks the customer whether this solved it. */
  askedIn?: string,
): Promise<void> {
  const ticket = await lockTicket(tx, orgId, ticketId);
  const { status = ticket.status, priority = ticket.priority, assigneeId = ticket.assigneeId, type = ticket.type } = change;
  const changes = {
    ...changed("status", ticket.status, status),
    ...changed("priority", ticket.priority, priority),
    ...changed("assigneeId", ticket.assigneeId, assigneeId),
    ...changed("type", ticket.type, type),
  };
  if (!Object.keys(changes).length) return;
  if ("assigneeId" in changes && assigneeId !== null && !(await isMember(orgId, assigneeId)))
    throw new NotFoundError("Assignee");
  const sla = applyStatus(changePriority(ticket, ticket.priority, priority), status, now);
  await saveChanges(tx, ticket, { status, priority, assigneeId, type, sla, askedIn }, now);
  await audit(tx, orgId, ticketId, actor, "ticket.updated", changes);
  if ("type" in changes && actor.type === "user") {
    // Kept beside the agent's own answer, so evaluations can compare the two.
    const [latest] = await tx.select({ id: triageResults.id }).from(triageResults)
      .where(and(eq(triageResults.orgId, orgId), eq(triageResults.ticketId, ticketId))).orderBy(desc(triageResults.createdAt)).limit(1);
    if (latest) await tx.update(triageResults).set({ correctedType: type, correctedBy: actor.id })
      .where(and(eq(triageResults.orgId, orgId), eq(triageResults.id, latest.id)));
  }
}

/** Applies what the agent found, except where a teammate has already decided. */
export async function applyTriage(
  tx: Tx, orgId: string, ticketId: string, found: { type?: string; priority?: Priority; escalated: boolean }, now: Date,
): Promise<void> {
  const ticket = await lockTicket(tx, orgId, ticketId);
  const byTeammate = await tx.select({ data: auditEvents.data }).from(auditEvents).where(and(
    eq(auditEvents.orgId, orgId), eq(auditEvents.ticketId, ticketId), eq(auditEvents.actorType, "user"), eq(auditEvents.action, "ticket.updated")));
  const decided = (field: string) => byTeammate.some((e) => field in (e.data as object));
  const earlier = await tx.select({ id: triageResults.id }).from(triageResults)
    .where(and(eq(triageResults.orgId, orgId), eq(triageResults.ticketId, ticketId), isNotNull(triageResults.result))).limit(1);
  const higher = (a: Priority, b: Priority) => PRIORITIES.indexOf(a) > PRIORITIES.indexOf(b) ? a : b;
  // Later messages can raise the priority, but a "thanks" does not lower it.
  let priority = found.priority ?? ticket.priority;
  if (earlier.length) priority = higher(priority, ticket.priority);
  if (found.escalated) priority = higher(priority, "high");
  await updateTicket(tx, orgId, ticketId, {
    priority: decided("priority") ? undefined : priority,
    type: decided("type") ? undefined : found.type,
  }, { type: "system", id: "agent" }, now);
}

/** Drafts answer the conversation as it was, so any new message replaces them. */
export async function supersedeDrafts(tx: Tx, orgId: string, ticketId: string): Promise<void> {
  await tx.update(drafts).set({ status: "superseded", autoSendAt: null })
    .where(and(eq(drafts.orgId, orgId), eq(drafts.ticketId, ticketId), inArray(drafts.status, ["ready", "blocked"])));
  await tx.update(tickets).set({ aiState: null }).where(and(eq(tickets.orgId, orgId), eq(tickets.id, ticketId)));
}

/** Locks the ticket, so changes to it happen one at a time. */
export async function lockTicket(tx: Tx, orgId: string, ticketId: string): Promise<Ticket> {
  const [ticket] = await tx.select().from(tickets)
    .where(and(eq(tickets.orgId, orgId), eq(tickets.id, ticketId))).for("update");
  if (!ticket || ticket.erasedAt) throw new NotFoundError("Ticket");
  return ticket;
}

const changed = <T>(name: string, from: T, to: T) => (from === to ? {} : { [name]: { from, to } });

export async function saveChanges(tx: Tx, before: Ticket, after: {
  status: Status; sla: SlaState; priority?: Priority; assigneeId?: string | null; type?: string | null; askedIn?: string;
  /** A reply on its way carries the new status to the system that owns the ticket. */
  withReply?: boolean;
  /** The change was read from that system. */
  theirs?: { closed: boolean };
}, now: Date): Promise<void> {
  const { status, sla, priority, assigneeId, type } = after;
  const { firstResponseDueAt, firstRespondedAt, resolutionDueAt, pausedAt } = sla;
  await tx.update(tickets).set({
    status, priority, assigneeId, type, firstResponseDueAt, firstRespondedAt, resolutionDueAt, pausedAt,
    solvedAt: status === "solved" ? before.solvedAt ?? now : null,
    updatedAt: now,
  }).where(and(eq(tickets.orgId, before.orgId), eq(tickets.id, before.id)));

  if (before.source !== "native" && !after.theirs && status !== before.status) {
    const from = before.statusFrom ?? before.status;
    await tx.update(tickets).set({ statusFrom: from === status ? null : from }).where(and(eq(tickets.orgId, before.orgId), eq(tickets.id, before.id)));
    if (!after.withReply) await enqueue(tx, "write-back", { orgId: before.orgId, ticketId: before.id });
  }
  // Closed there long after it was solved, or because our "open" could not be applied. Neither is a new solution.
  if (status === "solved" && before.status !== "solved" && !after.theirs?.closed) await startResolution(tx, before.orgId, before.id, now, after.askedIn);
  if (status === "open" && before.status !== "open") await recordResolution(tx, before.orgId, before.id, "customer_no", now);

  if (before.source !== "native") return;
  // Checks do nothing while the clock is paused, so ending a pause needs a new one even if the due time is the same.
  const resumed = before.pausedAt !== null && pausedAt === null;
  const job = { orgId: before.orgId, ticketId: before.id };
  if (!firstRespondedAt && (resumed || firstResponseDueAt.getTime() !== before.firstResponseDueAt.getTime()))
    await enqueue(tx, "sla-check", { ...job, kind: "first_response" }, { startAfter: firstResponseDueAt });
  if (resumed || resolutionDueAt.getTime() !== before.resolutionDueAt.getTime())
    await enqueue(tx, "sla-check", { ...job, kind: "resolution" }, { startAfter: resolutionDueAt });
}

export async function saveContact(tx: Tx, orgId: string, email: string, name: string): Promise<string> {
  const [account] = await tx.select({ id: accounts.id }).from(accounts)
    .where(and(eq(accounts.orgId, orgId), eq(accounts.domain, email.toLowerCase().split("@").at(-1)!)));
  const [{ id }] = await tx.insert(contacts).values({ orgId, email: email.toLowerCase(), name: name || email, accountId: account?.id })
    .onConflictDoUpdate({
      target: [contacts.orgId, contacts.email], set: { accountId: sql`coalesce(excluded.account_id, ${contacts.accountId})` } })
    .returning({ id: contacts.id });
  return id;
}

async function saveCustomerMessage(
  tx: Tx, orgId: string, ticketId: string, contactId: string, m: NewMessage, now: Date,
  next: "run-agent" | "check-thanks" = "run-agent",
): Promise<string> {
  const [{ id }] = await tx.insert(messages).values({
    orgId, ticketId, kind: "inbound", contactId, bodyText: maskSecrets(m.bodyText),
    emailMessageId: m.emailMessageId, isAutomated: m.isAutomated, createdAt: now,
  }).returning({ id: messages.id });
  if (m.attachments.length)
    await tx.insert(attachments).values(m.attachments.map((a) => ({
      orgId, messageId: id, ...a, sizeBytes: a.content.length, createdAt: now })));
  if (!m.isAutomated) await enqueue(tx, next, { orgId, ticketId, messageId: id });
  return id;
}

/** Sends a reply again. The caller must have warned that an "unknown" one may already have arrived. */
export async function retryDelivery(tx: Tx, orgId: string, messageId: string, userId: string): Promise<void> {
  const [message] = await tx.update(messages).set({ delivery: "queued" })
    .where(and(eq(messages.orgId, orgId), eq(messages.id, messageId), inArray(messages.delivery, ["failed", "unknown"])))
    .returning({ ticketId: messages.ticketId });
  if (!message) throw new ConflictError();
  const [ticket] = await tx.select().from(tickets).where(and(eq(tickets.orgId, orgId), eq(tickets.id, message.ticketId)));
  await deliver(tx, ticket, messageId);
  await audit(tx, orgId, message.ticketId, { type: "user", id: userId }, "reply.retried", { messageId });
}
