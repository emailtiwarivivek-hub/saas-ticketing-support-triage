import { and, desc, eq, exists, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { contacts, messages, tickets } from "../../db/schema";
import type { Tx } from "../../db/tenant";
import type { InboundEmail } from "./parse";

/** Finds the ticket an email belongs to. Never matches on subject. */
export async function findThread(tx: Tx, orgId: string, email: InboundEmail): Promise<string | null> {
  if (email.replyToken) {
    const [ticket] = await tx.select({ id: tickets.id }).from(tickets)
      .where(and(eq(tickets.orgId, orgId), eq(tickets.replyToken, email.replyToken)));
    if (ticket) return ticket.id;
  }
  if (!email.references.length) return null;
  // Message IDs are not secret, so the sender must already have written in the ticket.
  const earlier = alias(messages, "earlier");
  const [match] = await tx.select({ ticketId: messages.ticketId }).from(messages).where(and(
    eq(messages.orgId, orgId),
    inArray(messages.emailMessageId, email.references),
    exists(tx.select({ id: earlier.id }).from(earlier)
      .innerJoin(contacts, and(eq(contacts.orgId, earlier.orgId), eq(contacts.id, earlier.contactId)))
      .where(and(eq(earlier.orgId, orgId), eq(earlier.ticketId, messages.ticketId), eq(contacts.email, email.fromEmail)))),
  )).orderBy(desc(messages.seq)).limit(1);
  return match?.ticketId ?? null;
}
