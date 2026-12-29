import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { ExternalComment, ExternalTicket } from "../connectors/helpdesk";
import { messages, tickets } from "../db/schema";
import type { Tx } from "../db/tenant";
import { enqueue } from "../worker/queue";
import { audit } from "./audit";
import { getMode } from "./autonomy";
import { maskSecrets } from "./mask";
import { mayBeThanks } from "./resolution";
import { applyStatus } from "./sla";
import { insertTicket, saveChanges, saveContact, supersedeDrafts } from "./tickets";

const zendesk = { type: "system" as const, id: "zendesk" };

/**
 * Makes our copy of a ticket match the system that owns it. `ticket` is null when it was deleted there.
 * `own` holds comments that are ours: our message ID and their comment ID. Running it again changes nothing.
 */
export async function saveExternalTicket(tx: Tx, orgId: string, input: {
  connectionId: string; startedAt: Date; externalId: string; ticket: ExternalTicket | null; own: Map<string, string>; now: Date;
}): Promise<void> {
  const { connectionId, startedAt, externalId, ticket: theirs, own, now } = input;
  // Two events about a new ticket must not both create it.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${connectionId}:${externalId}`}, 0))`);
  const thisTicket = and(eq(tickets.orgId, orgId), eq(tickets.connectionId, connectionId), eq(tickets.externalId, externalId));
  let [ours] = await tx.select().from(tickets).where(thisTicket).for("update");
  if (ours?.erasedAt) return;

  if (!theirs || theirs.merged) {
    if (!ours || ours.externalClosed) return;
    await supersedeDrafts(tx, orgId, ours.id);
    // Not a solution, so nobody is asked about it and results do not count it.
    await tx.update(tickets).set({ status: "solved", solvedAt: ours.solvedAt ?? now, statusFrom: null, externalClosed: true, externalUpdatedAt: theirs?.updatedAt ?? now, updatedAt: now }).where(thisTicket);
    await audit(tx, orgId, ours.id, zendesk, "ticket.closed_elsewhere", { merged: Boolean(theirs) });
    return;
  }
  // An older answer that arrived late.
  if (ours?.externalUpdatedAt && ours.externalUpdatedAt > theirs.updatedAt) return;

  if (!ours) {
    const contactId = await contactFor(tx, orgId, theirs.requester);
    // What was already finished before we were connected is history. Anything newer goes through the usual steps below.
    const status = theirs.createdAt < startedAt ? theirs.status : "new";
    ours = await insertTicket(tx, orgId, {
      subject: maskSecrets(theirs.subject), contactId, status, now: theirs.createdAt, source: "zendesk", connectionId, externalId,
      ...(status === "solved" && { solvedAt: theirs.updatedAt }),
    });
    await audit(tx, orgId, ours.id, zendesk, "ticket.created", { number: ours.number });
  }
  const ticketId = ours.id, inTicket = and(eq(messages.orgId, orgId), eq(messages.ticketId, ticketId));

  for (const [messageId, commentId] of own)
    await tx.update(messages).set({ externalId: commentId, delivery: "sent" }).where(and(inTicket, eq(messages.id, messageId), isNull(messages.externalId)));
  const known = new Set((await tx.select({ id: messages.externalId }).from(messages).where(and(inTicket, isNotNull(messages.externalId)))).map((m) => m.id));
  const added: { id: string; from: ExternalComment }[] = [];
  for (const c of theirs.comments.filter((c) => !known.has(c.externalId))) {
    const contactId = c.isStaff ? null : await contactFor(tx, orgId, c.author);
    const [{ id }] = await tx.insert(messages).values({
      orgId, ticketId, contactId, externalId: c.externalId, createdAt: c.createdAt,
      kind: !c.public ? "note" : c.isStaff ? "reply" : "inbound",
      bodyText: maskSecrets([c.body, ...c.files.map((f) => `[File in Zendesk: ${f}]`)].join("\n").replaceAll("\0", "").trim()),
      ...(c.isStaff && { externalAuthor: c.author.name, delivery: "sent" as const }),
    }).returning({ id: messages.id });
    added.push({ id, from: c });
  }
  const newPublic = added.filter((a) => a.from.public), fromCustomer = newPublic.filter((a) => !a.from.isStaff);
  if (newPublic.length) await supersedeDrafts(tx, orgId, ticketId);

  await tx.update(tickets).set({ subject: maskSecrets(theirs.subject), externalUpdatedAt: theirs.updatedAt, externalClosed: theirs.closed }).where(thisTicket);
  const firstRespondedAt = ours.firstRespondedAt ?? theirs.comments.find((c) => c.public && c.isStaff)?.createdAt ?? null;
  const waiting = fromCustomer.filter((a) => a.from.createdAt >= startedAt).at(-1);
  let { status } = theirs, statusFrom = ours.statusFrom;
  // Zendesk reopens a ticket for a "thank you" too. The check reopens ours unless thanks is all it says, and solves theirs again if it is.
  const thanks = waiting && fromCustomer.length === 1 && ours.status === "solved" && status === "open" && !waiting.from.files.length
    && mayBeThanks(waiting.from.body) && await getMode(tx, orgId, ours.type) !== "shadow";
  if (thanks) statusFrom = "open";
  // Our change is still on its way there, unless the customer wrote meanwhile.
  else if (fromCustomer.length) statusFrom = null;
  if (statusFrom) status = ours.status;
  await tx.update(tickets).set({ statusFrom }).where(thisTicket);
  if (status !== ours.status || firstRespondedAt !== ours.firstRespondedAt) {
    await saveChanges(tx, ours, { status, sla: applyStatus({ ...ours, firstRespondedAt }, status, now), theirs: { closed: theirs.closed } }, now);
    if (status !== ours.status) await audit(tx, orgId, ticketId, zendesk, "ticket.updated", { status: { from: ours.status, to: status } });
  }
  const lastPublic = theirs.comments.findLast((c) => c.public);
  if (waiting && lastPublic?.externalId === waiting.from.externalId)
    await enqueue(tx, thanks ? "check-thanks" : "run-agent", { orgId, ticketId, messageId: waiting.id });
}

/** Zendesk allows people without an email address, for example those who wrote by chat. */
const contactFor = (tx: Tx, orgId: string, person: { externalId: string; name: string; email: string | null }) =>
  saveContact(tx, orgId, person.email ?? `zendesk-${person.externalId}@${NO_EMAIL}`, person.name);
const NO_EMAIL = "no-email.invalid";
export const showEmail = (email: string) => email.endsWith(`@${NO_EMAIL}`) ? "no email address" : email;

/** Whether a message of ours may already be there without us knowing. */
export async function hasUnconfirmed(tx: Tx, orgId: string, connectionId: string, externalId: string): Promise<boolean> {
  const rows = await tx.select({ id: messages.id }).from(messages)
    .innerJoin(tickets, and(eq(tickets.orgId, messages.orgId), eq(tickets.id, messages.ticketId)))
    .where(and(eq(messages.orgId, orgId), eq(tickets.connectionId, connectionId), eq(tickets.externalId, externalId), isNull(messages.externalId),
      inArray(messages.delivery, ["queued", "sending", "unknown", "failed"]))).orderBy(desc(messages.seq)).limit(1);
  return rows.length > 0;
}
