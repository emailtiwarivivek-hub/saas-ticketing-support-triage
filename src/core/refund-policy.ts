import { and, eq, gt, inArray } from "drizzle-orm";
import type { Order, RefundQuote } from "../connectors/store";
import { actionProposals, refundLimits, returnPolicies } from "../db/schema";
import type { Tx } from "../db/tenant";
import { audit } from "./audit";
import { add, isZero, money, show, units, type Money } from "./money";

const DAY = 86_400_000;
/** One row per currency. Without a row, nothing may be refunded in that currency. */
export type RefundLimits = { perRefund: string; perDay: string; currency: string; maxOrderAgeDays: number };
export type ReturnPolicy = { windowDays: number; conditions: string; excludedTags: string[]; returnShippingPaidBy: "store" | "customer" };
/** What the rules need to know about an order. Stored with a proposal, so an approval covers it. */
export type OrderFacts = Pick<Order, "createdAt" | "cancelledAt" | "disputes" | "complete"> & { deliveredAt: string | null; tags: string[] };

/** `lineIds`: only the tags of the products in question count. */
export function factsOf(order: Order, lineIds: string[]): OrderFacts {
  const delivered = order.shipments.map((s) => s.deliveredAt);
  return {
    createdAt: order.createdAt, cancelledAt: order.cancelledAt, disputes: order.disputes, complete: order.complete,
    // The last parcel counts, so nobody loses days because of a split delivery.
    deliveredAt: delivered.length && delivered.every(Boolean) ? delivered.sort().at(-1)! : null,
    tags: [...new Set(order.lines.filter((l) => lineIds.includes(l.id)).flatMap((l) => l.tags))],
  };
}

const days = (since: string, now: Date) => (now.getTime() - new Date(since).getTime()) / DAY;

/** For returns and refunds alike. */
function checkOrder(order: OrderFacts, policy: ReturnPolicy | null, now: Date): string[] {
  const reasons: string[] = [];
  if (!order.complete) reasons.push("This order is too large to check here. Handle it in Shopify.");
  // The bank may already have taken the money back, so paying again would pay twice.
  if (order.disputes.some((d) => d !== "WON" && d !== "PREVENTED")) reasons.push("There is a bank dispute about this order.");
  if (!policy) reasons.push("An admin must enter the return policy first.");
  else {
    const excluded = order.tags.find((t) => policy.excludedTags.some((x) => x.toLowerCase() === t.toLowerCase()));
    if (excluded) reasons.push(`Products tagged “${excluded}” are excluded from returns.`);
    if (order.deliveredAt && days(order.deliveredAt, now) > policy.windowDays) reasons.push(`It was delivered more than ${policy.windowDays} days ago.`);
  }
  return reasons;
}

export function checkReturn({ order, policy, now }: { order: OrderFacts; policy: ReturnPolicy | null; now: Date }): { allowed: boolean; reasons: string[] } {
  const reasons = checkOrder(order, policy, now);
  return { allowed: !reasons.length, reasons };
}

/** Everything that must hold before money goes back. A person must still approve it. */
export function checkRefund({ quote, order, limits, refundedToday, policy, now }: {
  quote: Pick<RefundQuote, "total">; order: OrderFacts; limits: RefundLimits | null; refundedToday: Money; policy: ReturnPolicy | null; now: Date;
}): { allowed: boolean; reasons: string[] } {
  const reasons = checkOrder(order, policy, now), { total } = quote, { currency } = total;
  if (isZero(total)) reasons.push("Nothing is left to refund for these items.");
  // Amounts in different currencies are never compared.
  if (!limits || limits.currency !== currency) reasons.push(`No refund limit is set for ${currency}.`);
  else {
    if (units(total.amount) > units(limits.perRefund)) reasons.push(`${show(total)} is over the limit of ${show(money(limits.perRefund, currency))} per refund.`);
    if (units(add(currency, [total, refundedToday]).amount) > units(limits.perDay)) reasons.push(`It would go over the limit of ${show(money(limits.perDay, currency))} within 24 hours.`);
    if (days(order.createdAt, now) > limits.maxOrderAgeDays) reasons.push(`The order is more than ${limits.maxOrderAgeDays} days old.`);
  }
  return { allowed: !reasons.length, reasons };
}

export async function getPolicy(tx: Tx, orgId: string): Promise<ReturnPolicy | null> {
  const [row] = await tx.select().from(returnPolicies).where(eq(returnPolicies.orgId, orgId));
  return row ?? null;
}
export const listLimits = (tx: Tx, orgId: string) => tx.select().from(refundLimits).where(eq(refundLimits.orgId, orgId)).orderBy(refundLimits.currency);

/** Locks the limit until the transaction ends, so two refunds cannot both use what is left of the day. */
export async function lockLimits(tx: Tx, orgId: string, currency: string): Promise<RefundLimits | null> {
  const [row] = await tx.select().from(refundLimits).where(and(eq(refundLimits.orgId, orgId), eq(refundLimits.currency, currency))).for("update");
  return row ?? null;
}

/** Refunds started in the last 24 hours. An unclear one counts, because it may have been paid. */
export async function refundedToday(tx: Tx, orgId: string, currency: string, now: Date): Promise<Money> {
  const rows = await tx.select({ params: actionProposals.params }).from(actionProposals).where(and(eq(actionProposals.orgId, orgId), eq(actionProposals.action, "propose_refund"),
    inArray(actionProposals.status, ["running", "done", "unknown"]), gt(actionProposals.startedAt, new Date(now.getTime() - DAY))));
  return add(currency, rows.flatMap((r) => { const total = (r.params as { quote?: RefundQuote }).quote?.total; return total?.currency === currency ? [total] : []; }));
}

export async function saveLimits(tx: Tx, orgId: string, userId: string, limits: RefundLimits): Promise<void> {
  await tx.insert(refundLimits).values({ orgId, ...limits }).onConflictDoUpdate({ target: [refundLimits.orgId, refundLimits.currency], set: limits });
  await audit(tx, orgId, null, { type: "user", id: userId }, "refund_limits.changed", limits);
}

export async function savePolicy(tx: Tx, orgId: string, userId: string, policy: ReturnPolicy): Promise<void> {
  await tx.insert(returnPolicies).values({ orgId, ...policy }).onConflictDoUpdate({ target: returnPolicies.orgId, set: policy });
  await audit(tx, orgId, null, { type: "user", id: userId }, "return_policy.changed", policy);
}
