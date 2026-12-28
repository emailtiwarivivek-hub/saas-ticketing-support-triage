import { and, asc, eq, isNull, ne } from "drizzle-orm";
import { accounts, contacts, messages, tickets } from "../db/schema";
import type { Tx } from "../db/tenant";

export type TicketContext = NonNullable<Awaited<ReturnType<typeof loadTicket>>>;

/** What the agent may read about one ticket. Internal notes are never included. */
export async function loadTicket(tx: Tx, orgId: string, ticketId: string) {
  const [ticket] = await tx.select({
    orgId: tickets.orgId, ticketId: tickets.id, contactId: tickets.contactId, subject: tickets.subject, status: tickets.status,
    accountName: accounts.name, tier: accounts.tier,
  }).from(tickets)
    .innerJoin(contacts, and(eq(contacts.orgId, tickets.orgId), eq(contacts.id, tickets.contactId)))
    .leftJoin(accounts, and(eq(accounts.orgId, contacts.orgId), eq(accounts.id, contacts.accountId)))
    .where(and(eq(tickets.orgId, orgId), eq(tickets.id, ticketId), isNull(tickets.erasedAt)));
  if (!ticket) return null;
  const thread = await tx.select({
    id: messages.id, kind: messages.kind, text: messages.bodyText, isAutomated: messages.isAutomated, at: messages.createdAt,
  }).from(messages)
    .where(and(eq(messages.orgId, orgId), eq(messages.ticketId, ticketId), ne(messages.kind, "note"))).orderBy(asc(messages.seq));
  return { ...ticket, tier: ticket.tier ?? "standard" as const, messages: thread };
}

const MAX_MESSAGE = 8000, MAX_MESSAGES = 20;

/** The conversation as data. JSON quoting stops message text from posing as the end of it. */
export function conversation(t: TicketContext): string {
  const all = t.messages.filter((m) => !m.isAutomated);
  const shown = all.length > MAX_MESSAGES ? [all[0], ...all.slice(1 - MAX_MESSAGES)] : all;
  return asData("conversation", {
    subject: t.subject,
    ...(shown.length < all.length && { note: `${all.length - shown.length} messages after the first are left out` }),
    messages: shown.map((m) => ({
      from: m.kind === "inbound" ? "customer" : "support", date: m.at.toISOString().slice(0, 10),
      text: m.text.length > MAX_MESSAGE ? `${m.text.slice(0, MAX_MESSAGE)} [the rest is left out]` : m.text,
    })),
  });
}

export const asData = (tag: string, value: unknown) =>
  `<${tag}>\n${JSON.stringify(value, null, 1).replaceAll("<", "\\u003c")}\n</${tag}>`;
