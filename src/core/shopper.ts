import { and, count, countDistinct, eq, gt, isNotNull, isNull } from "drizzle-orm";
import type { Order, OrderSummary, Store } from "../connectors/store";
import { addLookup, findOrg } from "../db/org-lookup";
import { contacts, ticketOrders, tickets } from "../db/schema";
import { withTenant, type Tx } from "../db/tenant";
import { enqueue } from "../worker/queue";
import { audit } from "./audit";
import { linkToken } from "./links";
import { runAgentAgain, sendNotice } from "./requester";
import { lockTicket, updateTicket } from "./tickets";

const HOUR = 3_600_000, LINK_LASTS = 7 * 24 * HOUR, PER_HOUR = 5, EMAILS_PER_ORDER = 3;

type Scope = { orgId: string; ticketId: string; contactId: string };
export type Resolved =
  /** The shopper opened the link we sent to the address on the order. */
  | { status: "verified"; order: Order }
  /** The order has the sender's address, but anyone can write an address into an email. Only its general state may be told. */
  | { status: "matched"; order: Order }
  | { status: "choose"; orderNames: string[] }
  /** The same for an order that does not exist and for someone else's, so that nobody learns which it is. */
  | { status: "needs_verification" };

/** "#1042" as the shopper typed it. Null for what cannot be an order number. */
export function readOrderName(typed: string): string | null {
  const name = typed.trim().replace(/^(order|nr|no|number)?[\s.:#]+/i, "");
  return /^(?=.*\d)[\w.-]{1,30}$/.test(name) ? name.toUpperCase() : null;
}

const contactEmail = async (tx: Tx, { orgId, contactId }: Scope) =>
  (await tx.select({ email: contacts.email }).from(contacts).where(and(eq(contacts.orgId, orgId), eq(contacts.id, contactId))))[0].email;
const isTheirs = (order: OrderSummary, email: string) => order.email?.toLowerCase() === email.toLowerCase();

/** Which order the shopper means, and what they may know about it. */
export async function resolveOrder(scope: Scope, input: { orderName?: string | null }, store: Store): Promise<Resolved> {
  const { orgId, ticketId } = scope, orderName = input.orderName ?? null;
  const { email, confirmed } = await withTenant(orgId, async (tx) => ({
    email: await contactEmail(tx, scope),
    confirmed: await tx.select().from(ticketOrders).where(and(eq(ticketOrders.orgId, orgId), eq(ticketOrders.ticketId, ticketId),
      eq(ticketOrders.connectionId, store.connectionId), isNotNull(ticketOrders.verifiedBy))),
  }));
  const known = orderName ? confirmed.find((o) => o.orderName === orderName) : confirmed.length === 1 ? confirmed[0] : undefined;
  if (known) {
    const order = await store.getOrder(known.externalOrderId!);
    if (order) return { status: "verified", order };
  }
  const found = (await store.findOrders(orderName ? { orderName } : { email })).filter((o) => isTheirs(o, email));
  if (found.length > 1) return { status: "choose", orderNames: found.map((o) => o.name) };
  const order = found[0] && await store.getOrder(found[0].id);
  return order && isTheirs(order, email) ? { status: "matched", order } : { status: "needs_verification" };
}

export const ASK_TEXT = `Before we can look into this order, we need to know that it is yours.

If the order number is right, we have just sent a link to the email address that the order was placed with. Open it and confirm, and we will continue.

If no email arrives within a few minutes, please check the order number and reply here with the correct one.`;

/**
 * Asks at the address on the order whether the shopper may know about it. `order` is null when there is none with this number: the shopper gets the same reply.
 * "refused" means that a person must take over: too many numbers were tried, or the owner of an order said that it was not them.
 */
export async function askShopper(tx: Tx, scope: Scope, store: Pick<Store, "connectionId">, orderName: string, order: OrderSummary | null, now: Date): Promise<"asked" | "waiting" | "refused"> {
  const { orgId, ticketId, contactId } = scope, ticket = await lockTicket(tx, orgId, ticketId);
  const rows = await tx.select().from(ticketOrders).where(and(eq(ticketOrders.orgId, orgId), eq(ticketOrders.ticketId, ticketId)));
  if (rows.some((r) => r.deniedAt)) return "refused";
  if (rows.some((r) => r.orderName === orderName && !r.verifiedBy)) return "waiting";
  const since = new Date(now.getTime() - HOUR);
  // Locked, so that several tickets at once cannot try more numbers.
  await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.orgId, orgId), eq(contacts.id, contactId))).for("update");
  const [{ tried }] = await tx.select({ tried: countDistinct(ticketOrders.orderName) }).from(ticketOrders)
    .innerJoin(tickets, and(eq(tickets.orgId, ticketOrders.orgId), eq(tickets.id, ticketOrders.ticketId)))
    .where(and(eq(ticketOrders.orgId, orgId), eq(tickets.contactId, contactId), isNull(ticketOrders.verifiedBy), gt(ticketOrders.createdAt, since)));
  if (tried >= PER_HOUR) return "refused";
  const [{ asked }] = order ? await tx.select({ asked: count() }).from(ticketOrders)
    .where(and(eq(ticketOrders.orgId, orgId), eq(ticketOrders.externalOrderId, order.id), gt(ticketOrders.createdAt, since))) : [{ asked: 0 }];

  const [{ id }] = await tx.insert(ticketOrders).values({ orgId, ticketId, connectionId: store.connectionId, externalOrderId: order?.id, orderName, createdAt: now }).returning({ id: ticketOrders.id });
  // Someone may be using the order number to annoy its owner.
  if (order?.email && asked < EMAILS_PER_ORDER) {
    await addLookup(tx, orgId, "order_link", linkToken("order", id), id, new Date(now.getTime() + LINK_LASTS));
    await enqueue(tx, "order-mail", { orgId, id });
  }
  await sendNotice(tx, ticket, ASK_TEXT, now);
  await audit(tx, orgId, ticketId, { type: "system", id: null }, "order.asked", { ticketOrderId: id });
  return "asked";
}

export type OrderQuestion = { orgId: string; id: string; ticketId: string; orderName: string; askedBy: string; externalOrderId: string; answer: "yes" | "no" | null };

export async function readQuestion(tx: Tx, orgId: string, id: string): Promise<OrderQuestion | null> {
  const [row] = await tx.select({ o: ticketOrders, email: contacts.email }).from(ticketOrders)
    .innerJoin(tickets, and(eq(tickets.orgId, ticketOrders.orgId), eq(tickets.id, ticketOrders.ticketId)))
    .innerJoin(contacts, and(eq(contacts.orgId, tickets.orgId), eq(contacts.id, tickets.contactId)))
    .where(and(eq(ticketOrders.orgId, orgId), eq(ticketOrders.id, id), isNull(tickets.erasedAt)));
  return row?.o.externalOrderId ? { orgId, id, ticketId: row.o.ticketId, orderName: row.o.orderName, askedBy: row.email, externalOrderId: row.o.externalOrderId,
    answer: row.o.verifiedBy ? "yes" : row.o.deniedAt ? "no" : null } : null;
}

/** What an order link asks. Null when it is unknown or expired. Changes nothing. */
export async function findOrderQuestion(token: string): Promise<OrderQuestion | null> {
  const found = await findOrg("order_link", token);
  return found && withTenant(found.orgId, (tx) => readQuestion(tx, found.orgId, found.targetId));
}

export async function answerOrderQuestion(token: string, itWasMe: boolean, now: Date): Promise<boolean> {
  const question = await findOrderQuestion(token);
  if (!question) return false;
  const { orgId, ticketId, id } = question;
  return withTenant(orgId, async (tx) => {
    const ticket = await lockTicket(tx, orgId, ticketId);
    const [done] = await tx.update(ticketOrders).set(itWasMe ? { verifiedBy: "link", verifiedAt: now } : { deniedAt: now })
      .where(and(eq(ticketOrders.orgId, orgId), eq(ticketOrders.id, id), isNull(ticketOrders.verifiedBy), isNull(ticketOrders.deniedAt))).returning({ id: ticketOrders.id });
    if (!done) return false;
    await audit(tx, orgId, ticketId, { type: "contact", id: null }, itWasMe ? "order.confirmed" : "order.denied", { ticketOrderId: id });
    if (itWasMe) await runAgentAgain(tx, orgId, ticketId);
    else await updateTicket(tx, orgId, ticketId, { priority: "urgent", ...(ticket.status === "solved" && { status: "open" }) }, { type: "system", id: null }, now);
    return true;
  });
}

/** Everything a change to an order needs: the shopper confirmed it, on this ticket. */
export async function confirmedOrder(tx: Tx, orgId: string, ticketId: string, externalOrderId: string) {
  const [row] = await tx.select().from(ticketOrders).where(and(eq(ticketOrders.orgId, orgId), eq(ticketOrders.ticketId, ticketId),
    eq(ticketOrders.externalOrderId, externalOrderId), isNotNull(ticketOrders.verifiedBy)));
  return row ?? null;
}

/** Tells teammates why nothing was suggested. */
export const noteOrderProblem = (tx: Tx, orgId: string, id: string, problem: string | null) =>
  tx.update(ticketOrders).set({ problem }).where(and(eq(ticketOrders.orgId, orgId), eq(ticketOrders.id, id)));

export const listTicketOrders = (tx: Tx, orgId: string, ticketId: string) => tx.select().from(ticketOrders)
  .where(and(eq(ticketOrders.orgId, orgId), eq(ticketOrders.ticketId, ticketId))).orderBy(ticketOrders.createdAt);

