import { z } from "zod";
import { add, money, type Money } from "../../core/money";
import { withTenant } from "../../db/tenant";
import { accessToken, changeSettings, needsAttention } from "../connections";
import { ConnectionLostError, ProtectedDataError, ServiceRejectedError } from "../errors";
import type { Order, OrderSummary, RefundLine, RefundQuote, RefundResult, RefundStatus, Returnable, Store } from "../store";
import { request } from "./api";

// https://shopify.dev/docs/api/admin-graphql/2026-10, checked 2026-12-29

const MAX_LINES = 50, MAX_SHIPMENTS = 10, MAX_REFUNDS = 30, MAX_RETURNS = 10;
const bag = z.object({ presentmentMoney: z.object({ amount: z.string(), currencyCode: z.string() }) }).transform(({ presentmentMoney: m }): Money => money(m.amount, m.currencyCode));
const page = <T extends z.ZodType>(item: T) => z.object({ nodes: z.array(item), pageInfo: z.object({ hasNextPage: z.boolean() }) });
const MONEY = "{ presentmentMoney { amount currencyCode } }";

const SUMMARY = "id name email createdAt";
const summary = z.object({ id: z.string(), name: z.string(), email: z.string().nullable(), createdAt: z.string() });

const payment = z.object({ status: z.string(), kind: z.string() });
const ORDER = `${SUMMARY} updatedAt cancelledAt displayFinancialStatus displayFulfillmentStatus
  currentTotalPriceSet ${MONEY} totalRefundedSet ${MONEY} disputes { status }
  lineItems(first: ${MAX_LINES}) { nodes { id name quantity refundableQuantity discountedUnitPriceAfterAllDiscountsSet ${MONEY} product { tags } } pageInfo { hasNextPage } }
  fulfillments(first: ${MAX_SHIPMENTS + 1}) { displayStatus createdAt inTransitAt deliveredAt estimatedDeliveryAt trackingInfo(first: 5) { company number } }
  refunds(first: ${MAX_REFUNDS + 1}) { id note transactions(first: 10) { nodes { status kind } } }
  returns(first: ${MAX_RETURNS}) { nodes { id name status returnLineItems(first: 10) { nodes { returnReasonNote } } } pageInfo { hasNextPage } }`;
const order = summary.extend({
  updatedAt: z.string(), cancelledAt: z.string().nullable(), displayFinancialStatus: z.string().nullable(), displayFulfillmentStatus: z.string(),
  currentTotalPriceSet: bag, totalRefundedSet: bag, disputes: z.array(z.object({ status: z.string() })),
  lineItems: page(z.object({ id: z.string(), name: z.string(), quantity: z.number(), refundableQuantity: z.number(), discountedUnitPriceAfterAllDiscountsSet: bag, product: z.object({ tags: z.array(z.string()) }).nullable() })),
  fulfillments: z.array(z.object({ displayStatus: z.string().nullable(), createdAt: z.string(), inTransitAt: z.string().nullable(), deliveredAt: z.string().nullable(), estimatedDeliveryAt: z.string().nullable(),
    trackingInfo: z.array(z.object({ company: z.string().nullable(), number: z.string().nullable() })) })),
  refunds: z.array(z.object({ id: z.string(), note: z.string().nullable(), transactions: z.object({ nodes: z.array(payment) }) })),
  returns: page(z.object({ id: z.string(), name: z.string(), status: z.string(), returnLineItems: z.object({ nodes: z.array(z.object({ returnReasonNote: z.string().nullable() })) }) })),
});

/** Money has reached the shopper's bank only when every payment says so. */
export function refundStatus(payments: { status: string }[]): RefundStatus {
  if (payments.some((p) => p.status === "FAILURE" || p.status === "ERROR")) return "failed";
  return payments.length > 0 && payments.every((p) => p.status === "SUCCESS") ? "succeeded" : "pending";
}

const toOrder = (o: z.infer<typeof order>): Order => ({
  id: o.id, name: o.name, email: o.email, createdAt: o.createdAt, updatedAt: o.updatedAt, cancelledAt: o.cancelledAt,
  total: o.currentTotalPriceSet, refunded: o.totalRefundedSet, payment: o.displayFinancialStatus ?? "UNKNOWN", fulfillment: o.displayFulfillmentStatus,
  lines: o.lineItems.nodes.map((l) => ({ id: l.id, title: l.name, quantity: l.quantity, refundable: l.refundableQuantity, price: l.discountedUnitPriceAfterAllDiscountsSet, tags: l.product?.tags ?? [] })),
  shipments: o.fulfillments.slice(0, MAX_SHIPMENTS).map((f) => ({ status: f.displayStatus ?? "FULFILLED", sentAt: f.createdAt, movingSince: f.inTransitAt, deliveredAt: f.deliveredAt, expectedAt: f.estimatedDeliveryAt,
    tracking: f.trackingInfo.flatMap((t) => t.number ? [{ company: t.company ?? "", number: t.number }] : []) })),
  refunds: o.refunds.map((r) => ({ id: r.id, note: r.note ?? "", status: refundStatus(r.transactions.nodes) })),
  returns: o.returns.nodes.map((r) => ({ id: r.id, name: r.name, open: r.status === "OPEN" || r.status === "REQUESTED", notes: r.returnLineItems.nodes.map((l) => l.returnReasonNote ?? "") })),
  disputes: o.disputes.map((d) => d.status),
  complete: !o.lineItems.pageInfo.hasNextPage && !o.returns.pageInfo.hasNextPage && o.fulfillments.length <= MAX_SHIPMENTS && o.refunds.length <= MAX_REFUNDS,
});

const userErrors = z.array(z.object({ message: z.string() }));
const quoted = (s: string) => `"${s.replace(/["\\]/g, "")}"`;

export class ShopifyStore implements Store {
  constructor(private orgId: string, readonly connectionId: string, private shop: string) {}

  private async query<T>(query: string, variables: object, schema: z.ZodType<T>): Promise<T> {
    const { orgId, connectionId, shop } = this;
    try {
      const token = await accessToken(orgId, connectionId);
      let result = await request(shop, token, query, variables, schema);
      if (result === "unauthorized") result = await request(shop, await accessToken(orgId, connectionId, token), query, variables, schema);
      if (result !== "unauthorized") return result;
    } catch (e) {
      // Admins see it on the Connections page until the store is connected again.
      if (e instanceof ProtectedDataError) await withTenant(orgId, (tx) => changeSettings(tx, orgId, connectionId, { needsDataApproval: true }));
      throw e;
    }
    await withTenant(orgId, (tx) => needsAttention(tx, orgId, connectionId));
    throw new ConnectionLostError();
  }

  async findOrders(input: { orderName: string } | { email: string }): Promise<OrderSummary[]> {
    const search = "email" in input ? `email:${quoted(input.email)}` : `name:${quoted(input.orderName)}`;
    const { orders } = await this.query(`query($q: String!) { orders(first: 10, query: $q, sortKey: CREATED_AT, reverse: true) { nodes { ${SUMMARY} } } }`,
      { q: search }, z.object({ orders: z.object({ nodes: z.array(summary) }) }));
    // The search can also find similar ones.
    return orders.nodes.filter((o) => "email" in input ? o.email?.toLowerCase() === input.email.toLowerCase() : plainName(o.name) === plainName(input.orderName));
  }

  async getOrder(id: string): Promise<Order | null> {
    const found = await this.query(`query($id: ID!) { order(id: $id) { ${ORDER} } }`, { id }, z.object({ order: order.nullable() }));
    return found.order && toOrder(found.order);
  }

  async calculateRefund({ id, updatedAt }: Pick<Order, "id" | "updatedAt">, lines: RefundLine[]): Promise<RefundQuote> {
    const { order } = await this.query(`query($id: ID!, $lines: [RefundLineItemInput!]) { order(id: $id) { suggestedRefund(refundLineItems: $lines) {
        amountSet ${MONEY} suggestedTransactions { amountSet ${MONEY} gateway formattedGateway accountNumber parentTransaction { id } } } } }`,
      { id, lines: forShopify(lines) }, z.object({ order: z.object({ suggestedRefund: z.object({ amountSet: bag, suggestedTransactions: z.array(z.object({
        amountSet: bag, gateway: z.string().nullable(), formattedGateway: z.string().nullable(), accountNumber: z.string().nullable(), parentTransaction: z.object({ id: z.string() }).nullable() })) }).nullable() }).nullable() }));
    const suggested = order?.suggestedRefund;
    if (!suggested) throw new ServiceRejectedError("no refund", "Shopify cannot calculate a refund for this order.");
    const payments = suggested.suggestedTransactions.filter((t) => !/^0*(\.0*)?$/.test(t.amountSet.amount));
    // The shopper gets exactly what the payments add up to, so anything else must not be approved.
    if (payments.some((t) => !t.gateway || !t.parentTransaction || t.amountSet.currency !== suggested.amountSet.currency)
      || add(suggested.amountSet.currency, payments.map((t) => t.amountSet)).amount !== suggested.amountSet.amount)
      throw new ServiceRejectedError("unclear refund", "Shopify’s calculation for this order is not clear. Refund it in Shopify.");
    return {
      orderId: id, orderUpdatedAt: updatedAt, lines, total: suggested.amountSet,
      destination: payments.map((t) => [t.formattedGateway ?? t.gateway, t.accountNumber && `ending ${t.accountNumber.replace(/\W/g, "").slice(-4)}`,
        payments.length > 1 && `(${t.amountSet.amount} ${t.amountSet.currency})`].filter(Boolean).join(" ")).join(" and "),
      payments: payments.map((t) => ({ parentId: t.parentTransaction!.id, gateway: t.gateway!, amount: t.amountSet.amount })),
    };
  }

  async refund(quote: RefundQuote, key: string, note: string): Promise<RefundResult> {
    const { refundCreate } = await this.query(
      `mutation($input: RefundInput!, $key: String!) { refundCreate(input: $input) @idempotent(key: $key) { refund { id transactions(first: 10) { nodes { status kind } } } userErrors { message } } }`,
      { key, input: {
        orderId: quote.orderId, currency: quote.total.currency, note, notify: false, allowOverRefunding: false, refundLineItems: forShopify(quote.lines),
        transactions: quote.payments.map((p) => ({ orderId: quote.orderId, parentId: p.parentId, gateway: p.gateway, kind: "REFUND", amount: p.amount })) } },
      z.object({ refundCreate: z.object({ refund: z.object({ id: z.string(), transactions: z.object({ nodes: z.array(payment) }) }).nullable(), userErrors }) }));
    if (refundCreate.userErrors.length || !refundCreate.refund) throw new ServiceRejectedError("refund", "Shopify did not accept this refund. Nothing was paid.");
    return { refundId: refundCreate.refund.id, status: refundStatus(refundCreate.refund.transactions.nodes) };
  }

  async returnable(orderId: string): Promise<Returnable[]> {
    const { returnableFulfillments } = await this.query(`query($id: ID!) { returnableFulfillments(orderId: $id, first: ${MAX_SHIPMENTS}) { nodes {
        returnableFulfillmentLineItems(first: ${MAX_LINES}) { nodes { quantity fulfillmentLineItem { id lineItem { id } } } } } } }`, { id: orderId },
      z.object({ returnableFulfillments: z.object({ nodes: z.array(z.object({ returnableFulfillmentLineItems: z.object({ nodes: z.array(z.object({
        quantity: z.number(), fulfillmentLineItem: z.object({ id: z.string(), lineItem: z.object({ id: z.string() }) }) })) }) })) }) }));
    return returnableFulfillments.nodes.flatMap((f) => f.returnableFulfillmentLineItems.nodes.map((l) =>
      ({ lineItemId: l.fulfillmentLineItem.lineItem.id, shippedItemId: l.fulfillmentLineItem.id, quantity: l.quantity })));
  }

  async createReturn(orderId: string, items: { shippedItemId: string; quantity: number }[], note: string): Promise<{ returnId: string; name: string }> {
    const reasons = await this.query(`{ returnReasonDefinitions(first: 5, handles: ["other-reason"]) { nodes { id } } }`, {}, z.object({ returnReasonDefinitions: z.object({ nodes: z.array(z.object({ id: z.string() })) }) }));
    const reason = reasons.returnReasonDefinitions.nodes[0];
    if (!reason) throw new ServiceRejectedError("no reason", "Shopify has no fitting reason for returns. Create this one in Shopify.");
    const { returnCreate } = await this.query(`mutation($r: ReturnInput!) { returnCreate(returnInput: $r) { return { id name } userErrors { message } } }`,
      { r: { orderId, returnLineItems: items.map((i) => ({ fulfillmentLineItemId: i.shippedItemId, quantity: i.quantity, returnReasonDefinitionId: reason.id, returnReasonNote: note.slice(0, 255) })) } },
      z.object({ returnCreate: z.object({ return: z.object({ id: z.string(), name: z.string() }).nullable(), userErrors }) }));
    if (returnCreate.userErrors.length || !returnCreate.return) throw new ServiceRejectedError("return", "Shopify did not accept this return.");
    return { returnId: returnCreate.return.id, name: returnCreate.return.name };
  }
}

/** "#1042", "1042" and "order 1042" are the same order. */
export const plainName = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
// Stock stays as it is: whether an item can be sold again is for the people who have it.
const forShopify = (lines: RefundLine[]) => lines.map((l) => ({ ...l, restockType: "NO_RESTOCK" }));
