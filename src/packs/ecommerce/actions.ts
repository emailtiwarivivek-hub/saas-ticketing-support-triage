import { and, eq, inArray, ne } from "drizzle-orm";
import { z } from "zod";
import { ConnectionLostError, ServiceRejectedError } from "../../connectors/errors";
import { getStore, type Order, type RefundLine, type RefundQuote, type RefundResult, type Store } from "../../connectors/store";
import { ChangedError, defineAction, type Policy, type PolicyContext } from "../../core/define-action";
import { QUESTION } from "../../core/fix-message";
import { isZero, same, show, type Money } from "../../core/money";
import { checkRefund, checkReturn, factsOf, getPolicy, listLimits, lockLimits, refundedToday, type OrderFacts } from "../../core/refund-policy";
import { sendNotice } from "../../core/requester";
import { recordResolution } from "../../core/resolution";
import { confirmedOrder } from "../../core/shopper";
import { lockTicket, updateTicket } from "../../core/tickets";
import { actionProposals, tickets } from "../../db/schema";
import { withTenant, type Tx } from "../../db/tenant";
import { enqueue } from "../../worker/queue";

const moneySchema = z.strictObject({ amount: z.string(), currency: z.string() });
const line = z.strictObject({ lineItemId: z.string(), quantity: z.number().int().positive() });
const facts = z.strictObject({ createdAt: z.string(), cancelledAt: z.string().nullable(), disputes: z.array(z.string()), complete: z.boolean(), deliveredAt: z.string().nullable(), tags: z.array(z.string()) });
/** Everything a teammate sees and approves. Made by code from what the store says: the model only chose the items. */
const refundParams = z.strictObject({
  orderName: z.string(), items: z.array(z.string()), order: facts, refundedBefore: moneySchema, checks: z.array(z.string()),
  quote: z.strictObject({ orderId: z.string(), orderUpdatedAt: z.string(), lines: z.array(line).min(1), total: moneySchema, destination: z.string(),
    payments: z.array(z.strictObject({ parentId: z.string(), gateway: z.string(), amount: z.string() })) }),
});
export type RefundParams = z.infer<typeof refundParams>;
const returnParams = z.strictObject({
  orderName: z.string(), orderId: z.string(), orderUpdatedAt: z.string(), items: z.array(z.string()), order: facts, lines: z.array(line).min(1), checks: z.array(z.string()),
});
export type ReturnParams = z.infer<typeof returnParams>;

const storeFor = async (orgId: string): Promise<Store> => { const store = await getStore(orgId); if (!store) throw new ConnectionLostError(); return store; };

/** Checks the items against the order. The message is for the agent and for teammates. */
export class ItemsError extends Error { override name = "ItemsError"; }
function itemsOf(order: Order, lines: RefundLine[]): string[] {
  if (!lines.length || new Set(lines.map((l) => l.lineItemId)).size !== lines.length) throw new ItemsError("Name each item once.");
  return lines.map((l) => {
    const item = order.lines.find((x) => x.id === l.lineItemId);
    if (!item) throw new ItemsError("One of these items is not in this order.");
    if (l.quantity > item.refundable) throw new ItemsError(`Only ${item.refundable} x ${item.title} can still be refunded or returned.`);
    return `${l.quantity} x ${item.title}`;
  });
}

const windowCheck = (order: OrderFacts, days: number | undefined) => !order.deliveredAt ? "Not delivered yet" : `Within the ${days ?? 0}-day return policy`;

export async function prepareRefund(orgId: string, order: Order, lines: RefundLine[], store: Store): Promise<RefundParams> {
  const items = itemsOf(order, lines), quote = await store.calculateRefund(order, lines), known = factsOf(order, lines.map((l) => l.lineItemId));
  const { policy, limits } = await withTenant(orgId, async (tx) => ({ policy: await getPolicy(tx, orgId), limits: await listLimits(tx, orgId) }));
  const limit = limits.find((l) => l.currency === quote.total.currency);
  return { orderName: order.name, items, order: known, refundedBefore: order.refunded, quote,
    checks: [windowCheck(known, policy?.windowDays), `under your limit of ${limit ? show({ amount: limit.perRefund, currency: limit.currency }) : "0"} per refund`,
      isZero(order.refunded) ? "not refunded before" : `${show(order.refunded)} of this order was refunded before`] };
}

export async function prepareReturn(orgId: string, order: Order, lines: RefundLine[]): Promise<ReturnParams> {
  const items = itemsOf(order, lines), known = factsOf(order, lines.map((l) => l.lineItemId)), policy = await withTenant(orgId, (tx) => getPolicy(tx, orgId));
  return { orderName: order.name, orderId: order.id, orderUpdatedAt: order.updatedAt, items, order: known, lines,
    checks: [windowCheck(known, policy?.windowDays), ...(policy?.conditions ? [`Conditions: ${policy.conditions}`] : [])] };
}

/** One open suggestion per ticket and order, and only for a shopper who confirmed the order. */
async function mayPropose({ tx, orgId, ticketId, proposalId }: PolicyContext, action: string, orderId: string): Promise<string | null> {
  if (!await confirmedOrder(tx, orgId, ticketId, orderId)) return "The shopper has not confirmed that this order is theirs.";
  const others = await tx.select({ id: actionProposals.id, params: actionProposals.params }).from(actionProposals).where(and(eq(actionProposals.orgId, orgId), eq(actionProposals.action, action),
    inArray(actionProposals.status, ["proposed", "approved", "running", "unknown"]), proposalId ? ne(actionProposals.id, proposalId) : undefined));
  const idOf = (p: unknown) => (p as Partial<RefundParams>).quote?.orderId ?? (p as Partial<ReturnParams>).orderId;
  return others.some((o) => idOf(o.params) === orderId) ? "There is already an open suggestion for this order." : null;
}
const answer = (reasons: (string | null)[]): Policy => { const found = reasons.filter(Boolean); return found.length ? { allowed: false, reason: found.join(" ") } : { allowed: true }; };

type Refunded = RefundResult & { orderId: string; orderName: string; total: Money; destination: string };
const noteFor = (key: string) => `Support desk ${key}`;

export const proposeRefund = defineAction<RefundParams, Refunded>({
  name: "propose_refund",
  params: refundParams,
  describe: ({ quote, orderName, items, checks }) => ({
    title: `Refund ${show(quote.total)} for order ${orderName}`, approve: `Approve ${show(quote.total)}`,
    details: `${items.join("\n")}\n\nRefund: ${show(quote.total)} to ${quote.destination || "the original payment method"}\nChecks: ${checks.join(", ")}\n\nCalculated by Shopify for these items, without shipping costs. Stock is not changed.` }),
  async policy(ctx, p) {
    const { tx, orgId } = ctx, now = new Date(), { currency } = p.quote.total;
    // The limit's lock comes first: a second refund waits here until the first one counts.
    const limits = await lockLimits(tx, orgId, currency);
    const { reasons } = checkRefund({ quote: p.quote, order: p.order, limits, refundedToday: await refundedToday(tx, orgId, currency, now), policy: await getPolicy(tx, orgId), now });
    return answer([await mayPropose(ctx, "propose_refund", p.quote.orderId), ...reasons]);
  },
  async execute({ orgId }, p, key) {
    const store = await storeFor(orgId), order = await store.getOrder(p.quote.orderId);
    if (!order) throw new ServiceRejectedError("gone", "This order no longer exists in Shopify.");
    const changed = async () => new ChangedError("The order changed in Shopify after this was suggested. Nothing was paid.",
      await prepareRefund(orgId, order, p.quote.lines, store).catch((e) => { if (e instanceof ItemsError || e instanceof ServiceRejectedError) return null; throw e; }));
    // A dispute may not count as a change of the order.
    if (order.updatedAt !== p.quote.orderUpdatedAt || order.disputes.join() !== p.order.disputes.join()) throw await changed();
    const fresh = await store.calculateRefund(order, p.quote.lines);
    if (!same(fresh.total, p.quote.total) || fresh.destination !== p.quote.destination) throw await changed();
    const paid = await store.refund(p.quote, key, noteFor(key));
    if (paid.status === "failed") throw new ServiceRejectedError("payment", "Shopify could not pay this refund. Look at the order in Shopify.");
    return resultOf(p, paid);
  },
  async findExisting({ orgId }, p, key) {
    const order = await (await storeFor(orgId)).getOrder(p.quote.orderId), found = order?.refunds.find((r) => r.note.includes(key));
    if (found?.status === "failed") throw new ServiceRejectedError("payment", "Shopify could not pay this refund. Look at the order in Shopify.");
    return found ? resultOf(p, { refundId: found.id, status: found.status }) : null;
  },
  async complete(tx, { orgId, ticketId, proposalId }, r) {
    if (r.status === "succeeded") return tellRefunded(tx, orgId, ticketId, r, new Date());
    await tellShopper(tx, orgId, ticketId, `Your refund of ${show(r.total)} for order ${r.orderName} was approved and is being processed. It is still pending. We will write again when it has gone through.`, new Date());
    await enqueue(tx, "check-refund", { orgId, proposalId: proposalId! }, { startAfter: new Date(Date.now() + 3_600_000) });
  },
});
const resultOf = (p: RefundParams, paid: RefundResult): Refunded => ({ ...paid, orderId: p.quote.orderId, orderName: p.orderName, total: p.quote.total, destination: p.quote.destination });
export type RefundOutcome = Refunded;

/** Null when the ticket was erased meanwhile: the money still counts, but there is nobody to write to. */
async function tellShopper(tx: Tx, orgId: string, ticketId: string, text: string, now: Date): Promise<string | null> {
  const [open] = await tx.select({ erasedAt: tickets.erasedAt }).from(tickets).where(and(eq(tickets.orgId, orgId), eq(tickets.id, ticketId))).for("update");
  if (!open || open.erasedAt) return null;
  const ticket = await lockTicket(tx, orgId, ticketId);
  if (!ticket.firstRespondedAt) await tx.update(tickets).set({ firstRespondedAt: now }).where(and(eq(tickets.orgId, orgId), eq(tickets.id, ticketId)));
  return sendNotice(tx, ticket, text, now);
}

/** Shopify reported success, which is proof. The shopper can still say that it did not solve the problem. */
export async function tellRefunded(tx: Tx, orgId: string, ticketId: string, r: Refunded, now: Date): Promise<void> {
  const asked = await tellShopper(tx, orgId, ticketId, `Your refund of ${show(r.total)} for order ${r.orderName} has been paid to ${r.destination || "your original payment method"}. Your bank may need a few days to show it.\n\n${QUESTION}`, now);
  if (!asked) return;
  await updateTicket(tx, orgId, ticketId, { status: "solved" }, { type: "system", id: null }, now, asked);
  await recordResolution(tx, orgId, ticketId, "system_proof", now);
}

type Returned = { returnId: string; name: string; orderName: string; items: string[] };

export const proposeReturn = defineAction<ReturnParams, Returned>({
  name: "propose_return",
  params: returnParams,
  describe: ({ orderName, items, checks }) => ({ title: `Start a return for order ${orderName}`, approve: "Approve the return", details: `${items.join("\n")}\n\nChecks: ${checks.join(", ")}\n\nNo money is paid back yet.` }),
  async policy(ctx, p) {
    const { reasons } = checkReturn({ order: p.order, policy: await getPolicy(ctx.tx, ctx.orgId), now: new Date() });
    return answer([await mayPropose(ctx, "propose_return", p.orderId), ...reasons]);
  },
  async execute({ orgId }, p, key) {
    const store = await storeFor(orgId), order = await store.getOrder(p.orderId);
    if (!order) throw new ServiceRejectedError("gone", "This order no longer exists in Shopify.");
    if (order.updatedAt !== p.orderUpdatedAt) {
      const next = await prepareReturn(orgId, order, p.lines).catch((e) => { if (e instanceof ItemsError) return null; throw e; });
      throw new ChangedError("The order changed in Shopify after this was suggested. No return was started.", next);
    }
    const left = await store.returnable(p.orderId), items: { shippedItemId: string; quantity: number }[] = [];
    for (const l of p.lines) {
      let missing = l.quantity;
      // The same item can be in several parcels.
      for (const s of left.filter((s) => s.lineItemId === l.lineItemId)) {
        const quantity = Math.min(missing, s.quantity);
        if (quantity > 0) items.push({ shippedItemId: s.shippedItemId, quantity });
        missing -= quantity;
      }
      if (missing > 0) throw new ServiceRejectedError("not returnable", "Shopify does not allow a return of these items. They may not have been sent, or are in another return.");
    }
    return { ...await store.createReturn(p.orderId, items, noteFor(key)), orderName: p.orderName, items: p.items };
  },
  // Shopify's calls for returns take no key before version 2027-01, so ours is in the note.
  async findExisting({ orgId }, p, key) {
    const order = await (await storeFor(orgId)).getOrder(p.orderId), found = order?.returns.find((r) => r.notes.some((n) => n.includes(key)));
    return found ? { returnId: found.id, name: found.name, orderName: p.orderName, items: p.items } : null;
  },
  async complete(tx, { orgId, ticketId }, r) {
    const policy = await getPolicy(tx, orgId);
    await tellShopper(tx, orgId, ticketId, [`Your return for order ${r.orderName} is approved:\n${r.items.join("\n")}`, policy?.conditions,
      policy && (policy.returnShippingPaidBy === "store" ? "We pay for sending it back." : "You pay for sending it back."), "We will write to you about the next steps."].filter(Boolean).join("\n\n"), new Date());
  },
});
