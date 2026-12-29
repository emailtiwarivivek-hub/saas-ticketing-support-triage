import { and, count, desc, eq, gt, isNull } from "drizzle-orm";
import { addLookup, findOrg } from "../db/org-lookup";
import { confirmations, contacts, messages, tickets } from "../db/schema";
import { withTenant, type Tx } from "../db/tenant";
import { enqueue } from "../worker/queue";
import { confirmAccess, describeAccess, refuseAccess } from "./access";
import { audit } from "./audit";
import { deliver } from "./deliver";
import { findEmployee, type Employee } from "./directory";
import { linkToken } from "./links";
import { lockTicket, updateTicket } from "./tickets";

const HOUR = 3_600_000, LINK_LASTS = 7 * 24 * HOUR, PER_HOUR = 5;

export type Requester = {
  /** pending: the address is an employee's, but anyone can write an address into an email. */
  state: "verified" | "pending" | "unknown";
  employee: Employee | null;
  /** The employee told us that someone else wrote. */
  denied: boolean; asked: boolean;
};

export async function requesterOf(tx: Tx, orgId: string, ticketId: string): Promise<Requester> {
  const [contact] = await tx.select({ email: contacts.email }).from(tickets)
    .innerJoin(contacts, and(eq(contacts.orgId, tickets.orgId), eq(contacts.id, tickets.contactId))).where(and(eq(tickets.orgId, orgId), eq(tickets.id, ticketId)));
  const employee = contact ? await findEmployee(tx, orgId, contact.email) : null;
  const asked = await tx.select({ answer: confirmations.answer }).from(confirmations)
    .where(and(eq(confirmations.orgId, orgId), eq(confirmations.ticketId, ticketId)));
  const denied = asked.some((a) => a.answer === "no");
  const state = !employee?.active || denied ? "unknown" : asked.some((a) => a.answer === "yes") ? "verified" : "pending";
  return { state, employee, denied, asked: asked.length > 0 };
}
export const verifyRequester = async (tx: Tx, orgId: string, ticketId: string) => (await requesterOf(tx, orgId, ticketId)).state;

/** Someone who was signed in with this address needs no link. */
export async function markSignedIn(tx: Tx, orgId: string, ticketId: string, now: Date): Promise<void> {
  await tx.insert(confirmations).values({ orgId, ticketId, answer: "yes", answeredAt: now });
}

/**
 * Asks at the employee's own address whether they wrote this. With `paramsHash`, they confirm exactly the access that `text` describes.
 * Returns false when we have asked this person too often, because someone may be using their address to annoy them.
 */
export async function askRequester(tx: Tx, orgId: string, ticketId: string, now: Date, access?: { paramsHash: string; text: string }): Promise<boolean> {
  const ticket = await lockTicket(tx, orgId, ticketId);
  const [{ n }] = await tx.select({ n: count() }).from(confirmations)
    .innerJoin(tickets, and(eq(tickets.orgId, confirmations.orgId), eq(tickets.id, confirmations.ticketId)))
    .where(and(eq(confirmations.orgId, orgId), eq(tickets.contactId, ticket.contactId), isNull(confirmations.answer), gt(confirmations.createdAt, new Date(now.getTime() - HOUR))));
  if (n >= PER_HOUR) return false;
  const text = access ? `We received a request for this access in your name:\n\n${access.text}\n\nPlease confirm that you want it, or tell us that this was not you:`
    : "We received a message from your address. Please confirm that you wrote it, or tell us that this was not you:";
  const messageId = await sendNotice(tx, ticket, text, now);
  const [{ id }] = await tx.insert(confirmations).values({ orgId, ticketId, requestMessageId: messageId, paramsHash: access?.paramsHash, createdAt: now }).returning({ id: confirmations.id });
  await addLookup(tx, orgId, "requester_link", linkToken("confirm", id), id, new Date(now.getTime() + LINK_LASTS));
  await audit(tx, orgId, ticketId, { type: "system", id: null }, "requester.asked", { confirmationId: id, paramsHash: access?.paramsHash });
  return true;
}

/** Continues with the newest message, once we know who wrote it. */
export async function runAgentAgain(tx: Tx, orgId: string, ticketId: string): Promise<void> {
  const [last] = await tx.select({ id: messages.id }).from(messages).where(and(eq(messages.orgId, orgId), eq(messages.ticketId, ticketId),
    eq(messages.kind, "inbound"), eq(messages.isAutomated, false))).orderBy(desc(messages.seq)).limit(1);
  if (last) await enqueue(tx, "run-agent", { orgId, ticketId, messageId: last.id });
}

/** A fixed text from us in the ticket's conversation. Not written by AI. */
export async function sendNotice(tx: Tx, ticket: typeof tickets.$inferSelect, bodyText: string, now: Date): Promise<string> {
  const [{ id }] = await tx.insert(messages).values({
    orgId: ticket.orgId, ticketId: ticket.id, kind: "reply", isAutomated: true, delivery: "queued", bodyText, createdAt: now }).returning({ id: messages.id });
  await deliver(tx, ticket, id);
  return id;
}

type Question = { orgId: string; id: string; ticketId: string; subject: string; answer: "yes" | "no" | null; paramsHash: string | null; access: string | null };

/** What a confirmation link asks. Null when it is unknown, expired or replaced by a newer request. Changes nothing. */
export async function findConfirmation(token: string): Promise<Question | null> {
  const found = await findOrg("requester_link", token);
  return found && withTenant(found.orgId, async (tx) => {
    const [row] = await tx.select({ id: confirmations.id, ticketId: tickets.id, subject: tickets.subject, answer: confirmations.answer, paramsHash: confirmations.paramsHash })
      .from(confirmations).innerJoin(tickets, and(eq(tickets.orgId, confirmations.orgId), eq(tickets.id, confirmations.ticketId)))
      .where(and(eq(confirmations.orgId, found.orgId), eq(confirmations.id, found.targetId), isNull(tickets.erasedAt)));
    if (!row) return null;
    const access = row.paramsHash ? await describeAccess(tx, found.orgId, row.ticketId, row.paramsHash) : null;
    // They must see exactly what they confirm.
    return row.paramsHash && !row.answer && !access ? null : { orgId: found.orgId, ...row, access };
  });
}

export async function answerConfirmation(token: string, wroteIt: boolean, now: Date): Promise<boolean> {
  const question = await findConfirmation(token);
  if (!question) return false;
  const { orgId, ticketId, id, paramsHash } = question;
  return withTenant(orgId, async (tx) => {
    const ticket = await lockTicket(tx, orgId, ticketId);
    const [done] = await tx.update(confirmations).set({ answer: wroteIt ? "yes" : "no", answeredAt: now })
      .where(and(eq(confirmations.orgId, orgId), eq(confirmations.id, id), isNull(confirmations.answer))).returning({ id: confirmations.id });
    if (!done) return false;
    await audit(tx, orgId, ticketId, { type: "contact", id: ticket.contactId }, wroteIt ? "requester.confirmed" : "requester.denied", { confirmationId: id, paramsHash });
    if (!wroteIt) {
      await refuseAccess(tx, orgId, ticketId, now);
      await updateTicket(tx, orgId, ticketId, { priority: "urgent", ...(ticket.status === "solved" && { status: "open" }) }, { type: "system", id: null }, now);
    } else if (paramsHash) await confirmAccess(tx, orgId, ticketId, paramsHash, now);
    else await runAgentAgain(tx, orgId, ticketId);
    return true;
  });
}
