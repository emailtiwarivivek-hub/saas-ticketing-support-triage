import { createHmac } from "node:crypto";

export const SHOP = "acme.myshopify.com";
type Money = { presentmentMoney: { amount: string; currencyCode: string } };
type Line = { id: string; name: string; quantity: number; refundableQuantity: number; price: string; tax: string; tags: string[]; returned: number };
type Payment = { id: string; gateway: string; label: string; account: string | null; left: string };
type Refund = { id: string; note: string | null; key: string; amount: string; status: string };
type Shipment = { displayStatus: string; createdAt: string; inTransitAt: string | null; deliveredAt: string | null; estimatedDeliveryAt: string | null; trackingInfo: { company: string; number: string }[] };
export type FakeOrder = {
  id: string; name: string; email: string | null; currency: string; createdAt: string; updatedAt: string; cancelledAt: string | null; lines: Line[]; payments: Payment[]; refunds: Refund[];
  shipments: Shipment[]; returns: { id: string; name: string; status: string; notes: string[] }[]; disputes: string[]; manyLines: boolean;
};
const cents = (s: string) => Math.round(Number(s) * 100), text = (n: number) => (n / 100).toFixed(2);
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

/** A small Shopify store in memory that answers the requests we make, and calculates refunds itself as Shopify does. */
export class FakeShopify {
  orders: FakeOrder[] = [];
  asked: { query: string; variables: Record<string, unknown> }[] = [];
  uninstalled = false;
  /** Whether Shopify approved the app for customer details. */
  approved = true;
  /** How the next refunds end: their payments get this status. */
  refundAs = "SUCCESS";
  cost: { requestedQueryCost: number; throttleStatus: { maximumAvailable: number; currentlyAvailable: number; restoreRate: number } } | null = null;
  private next = 5000;
  private clock = Date.now();
  private touch(o: FakeOrder) { this.clock = Math.max(this.clock + 1000, Date.now()); o.updatedAt = new Date(this.clock).toISOString(); }

  /** One blue mug for 18.40 EUR, delivered three days ago, unless told otherwise. */
  add(o: { name?: string; email?: string | null; currency?: string; daysAgo?: number; lines?: Partial<Line>[]; payments?: Partial<Payment>[]; shipments?: Partial<Shipment>[]; disputes?: string[]; manyLines?: boolean } = {}): FakeOrder {
    const id = this.next++, lines = (o.lines ?? [{}]).map((l) => ({ id: `gid://shopify/LineItem/${this.next++}`, name: "Blue mug", quantity: 1, refundableQuantity: l.quantity ?? 1, price: "18.40", tax: "0", tags: [], returned: 0, ...l }));
    const total = text(lines.reduce((sum, l) => sum + (cents(l.price) + cents(l.tax)) * l.quantity, 0));
    const order: FakeOrder = {
      id: `gid://shopify/Order/${id}`, name: o.name ?? "#1042", email: o.email === undefined ? "dana@x.com" : o.email, currency: o.currency ?? "EUR", createdAt: ago(o.daysAgo ?? 7), updatedAt: ago(1), cancelledAt: null,
      lines, payments: (o.payments ?? [{}]).map((p) => ({ id: `gid://shopify/OrderTransaction/${this.next++}`, gateway: "shopify_payments", label: "Visa", account: "•••• •••• •••• 4242", left: total, ...p })), refunds: [], returns: [], disputes: o.disputes ?? [], manyLines: o.manyLines ?? false,
      shipments: (o.shipments ?? [{}]).map((s) => ({ displayStatus: "DELIVERED", createdAt: ago(5), inTransitAt: ago(5), deliveredAt: ago(3), estimatedDeliveryAt: ago(3), trackingInfo: [{ company: "DHL", number: "JD0140001" }], ...s })),
    };
    this.orders.push(order);
    return order;
  }
  /** Staff change the order in Shopify itself. */
  change(name: string, what: Partial<FakeOrder>) { const o = this.orders.find((x) => x.name === name)!; Object.assign(o, what); this.touch(o); }
  finishRefunds(status = "SUCCESS") { for (const o of this.orders) for (const r of o.refunds) if (r.status === "PENDING") r.status = status; }
  paid(name = "#1042") { return this.orders.find((o) => o.name === name)!.refunds.filter((r) => r.status !== "FAILURE").map((r) => r.amount); }

  /** What Shopify would send us. */
  event(topic: string, body: object = {}, o: { secret?: string; shop?: string; delivery?: string } = {}) {
    const raw = JSON.stringify({ shop_domain: o.shop ?? SHOP, ...body });
    return { raw, headers: { "x-shopify-topic": topic, "x-shopify-shop-domain": o.shop ?? SHOP, "x-shopify-webhook-id": o.delivery ?? "d1", "x-shopify-hmac-sha256": createHmac("sha256", o.secret ?? "shop-secret").update(raw).digest("base64") } };
  }
  /** The address that Shopify sends the admin back to after they agreed. */
  signedAnswer(state: string, o: { shop?: string; secret?: string } = {}) {
    const q = new URLSearchParams({ code: "c", host: "aG9zdA", shop: o.shop ?? SHOP, state, timestamp: "1" });
    q.set("hmac", createHmac("sha256", o.secret ?? "shop-secret").update([...q].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("&")).digest("hex"));
    return q;
  }

  answer(path: string, raw: string): Response {
    if (path.endsWith("/admin/oauth/access_token")) return Response.json({ access_token: "new", refresh_token: "r2", expires_in: 3600 });
    const { query, variables = {} } = JSON.parse(raw) as { query: string; variables?: Record<string, unknown> };
    this.asked.push({ query, variables });
    const extensions = this.cost ? { cost: this.cost } : undefined;
    if (this.uninstalled) return Response.json({ errors: "[API] Invalid API key or access token" }, { status: 401 });
    if (!this.approved && /email/.test(query)) return Response.json({ data: null, errors: [{ message: "This app is not approved to access the Order object.", extensions: { code: "ACCESS_DENIED" } }], extensions });
    return Response.json({ data: this.data(query, variables), extensions });
  }
  private data(query: string, v: Record<string, unknown>): unknown {
    const order = this.orders.find((o) => o.id === v.id), money = (o: FakeOrder, amount: string): Money => ({ presentmentMoney: { amount, currencyCode: o.currency } });
    if (query.includes("appUninstall")) { this.uninstalled = true; return { appUninstall: { userErrors: [] } }; }
    if (query.includes("webhookSubscriptionCreate")) return { webhookSubscriptionCreate: { userErrors: [] } };
    if (query.includes("returnReasonDefinitions")) return { returnReasonDefinitions: { nodes: [{ id: "gid://shopify/ReturnReasonDefinition/1" }] } };
    if (query.includes("refundCreate")) return { refundCreate: this.refund(v.input as Parameters<FakeShopify["refund"]>[0], String(v.key)) };
    if (query.includes("returnCreate")) {
      const r = v.r as { orderId: string; returnLineItems: { fulfillmentLineItemId: string; quantity: number; returnReasonNote: string }[] }, o = this.orders.find((x) => x.id === r.orderId)!;
      for (const l of r.returnLineItems) o.lines.find((x) => l.fulfillmentLineItemId.endsWith(x.id.split("/").at(-1)!))!.returned += l.quantity;
      const made = { id: `gid://shopify/Return/${this.next++}`, name: `${o.name}-R${o.returns.length + 1}`, status: "OPEN", notes: r.returnLineItems.map((l) => l.returnReasonNote) };
      o.returns.push(made); this.touch(o);
      return { returnCreate: { return: { id: made.id, name: made.name }, userErrors: [] } };
    }
    if (query.includes("returnableFulfillments")) return { returnableFulfillments: { nodes: order!.shipments.length ? [{ returnableFulfillmentLineItems: { nodes: order!.lines.filter((l) => l.quantity > l.returned)
      .map((l) => ({ quantity: l.quantity - l.returned, fulfillmentLineItem: { id: `gid://shopify/FulfillmentLineItem/${l.id.split("/").at(-1)}`, lineItem: { id: l.id } } })) } }] : [] } };
    if (query.includes("suggestedRefund")) {
      if (!order) return { order: null };
      let left = (v.lines as { lineItemId: string; quantity: number }[]).reduce((sum, l) => { const x = order.lines.find((i) => i.id === l.lineItemId)!; return sum + (cents(x.price) + cents(x.tax)) * Math.min(l.quantity, x.refundableQuantity); }, 0);
      left = Math.min(left, order.payments.reduce((sum, p) => sum + cents(p.left), 0));
      const total = text(left), suggestedTransactions = order.payments.map((p) => { const part = Math.min(left, cents(p.left)); left -= part; return { amountSet: money(order, text(part)), gateway: p.gateway, formattedGateway: p.label, accountNumber: p.account, parentTransaction: { id: p.id } }; });
      return { order: { suggestedRefund: { amountSet: money(order, total), suggestedTransactions } } };
    }
    if (query.includes("orders(")) {
      const q = String(v.q ?? ""), wanted = /^(email|name):"(.*)"$/.exec(q), plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
      return { orders: { nodes: this.orders.filter((o) => !wanted || (wanted[1] === "email" ? o.email?.toLowerCase() === wanted[2].toLowerCase() : plain(o.name).startsWith(plain(wanted[2]))))
        .map((o) => ({ id: o.id, name: o.name, email: o.email, createdAt: o.createdAt })) } };
    }
    if (!order) return { order: null };
    const refunded = order.refunds.filter((r) => r.status !== "FAILURE").reduce((sum, r) => sum + cents(r.amount), 0), all = order.lines.reduce((sum, l) => sum + (cents(l.price) + cents(l.tax)) * l.quantity, 0);
    return { order: {
      id: order.id, name: order.name, email: order.email, createdAt: order.createdAt, updatedAt: order.updatedAt, cancelledAt: order.cancelledAt, displayFinancialStatus: refunded ? "PARTIALLY_REFUNDED" : "PAID",
      displayFulfillmentStatus: order.shipments.length ? "FULFILLED" : "UNFULFILLED", currentTotalPriceSet: money(order, text(all - refunded)), totalRefundedSet: money(order, text(refunded)), disputes: order.disputes.map((status) => ({ status })),
      lineItems: { nodes: order.lines.map((l) => ({ id: l.id, name: l.name, quantity: l.quantity, refundableQuantity: l.refundableQuantity, discountedUnitPriceAfterAllDiscountsSet: money(order, l.price), product: { tags: l.tags } })), pageInfo: { hasNextPage: order.manyLines } },
      fulfillments: order.shipments, refunds: order.refunds.map((r) => ({ id: r.id, note: r.note, transactions: { nodes: [{ status: r.status, kind: "REFUND" }] } })),
      returns: { nodes: order.returns.map((r) => ({ id: r.id, name: r.name, status: r.status, returnLineItems: { nodes: r.notes.map((returnReasonNote) => ({ returnReasonNote })) } })), pageInfo: { hasNextPage: false } },
    } };
  }
  private refund(i: { orderId: string; currency: string; note: string; refundLineItems: { lineItemId: string; quantity: number }[]; transactions: { parentId: string; amount: string }[] }, key: string) {
    const o = this.orders.find((x) => x.id === i.orderId)!, shown = (r: Refund) => ({ refund: { id: r.id, transactions: { nodes: [{ status: r.status, kind: "REFUND" }] } }, userErrors: [] });
    const before = o.refunds.find((r) => r.key === key);
    if (before) return shown(before);
    const no = { refund: null, userErrors: [{ message: "SECRET reason" }] };
    if (i.currency !== o.currency || i.transactions.some((t) => cents(t.amount) > cents(o.payments.find((p) => p.id === t.parentId)?.left ?? "0"))) return no;
    if (i.refundLineItems.some((l) => l.quantity > (o.lines.find((x) => x.id === l.lineItemId)?.refundableQuantity ?? 0))) return no;
    const made: Refund = { id: `gid://shopify/Refund/${this.next++}`, note: i.note, key, amount: text(i.transactions.reduce((sum, t) => sum + cents(t.amount), 0)), status: this.refundAs };
    if (made.status !== "FAILURE") {
      for (const t of i.transactions) { const p = o.payments.find((x) => x.id === t.parentId)!; p.left = text(cents(p.left) - cents(t.amount)); }
      for (const l of i.refundLineItems) o.lines.find((x) => x.id === l.lineItemId)!.refundableQuantity -= l.quantity;
    }
    o.refunds.push(made); this.touch(o);
    return shown(made);
  }
}
