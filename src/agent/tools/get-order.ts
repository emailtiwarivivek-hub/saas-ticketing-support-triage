import { z } from "zod";
import { getStore, type Order, type Shipment } from "../../connectors/store";
import { isZero, show } from "../../core/money";
import { readOrderName, resolveOrder } from "../../core/shopper";
import type { AgentTool } from ".";

const words = (state: string) => state.toLowerCase().replaceAll("_", " ");
const day = (iso: string) => iso.slice(0, 10);
// Nothing was handed to a carrier in these states.
const NOT_SENT = ["CANCELED", "FAILURE", "LABEL_VOIDED"];
export const wasSent = (o: Order) => o.shipments.some((s) => !NOT_SENT.includes(s.status));

function shipment(s: Shipment, i: number, now: Date, full: boolean): string {
  const late = s.expectedAt && !s.deliveredAt && new Date(s.expectedAt) < now;
  return [`Parcel ${i + 1}: ${words(s.status)}.`, `Shipped on ${day(s.sentAt)}.`, s.movingSince && `On its way since ${day(s.movingSince)}.`,
    s.deliveredAt ? `Delivered on ${day(s.deliveredAt)}.` : !s.expectedAt ? "The carrier gave no delivery date."
      : late ? `It was expected on ${day(s.expectedAt)}, so it is late. The carrier gave no new date.` : `Expected on ${day(s.expectedAt)}.`,
    full && s.tracking.length > 0 && `Tracking: ${s.tracking.map((t) => `${t.company} ${t.number}`.trim()).join(", ")}.`].filter(Boolean).join(" ");
}

/** Live facts in plain sentences. Without a confirmed shopper only the general state, and never an address: we do not even ask Shopify for one. */
export function describeOrder(o: Order, full: boolean, now: Date): string {
  const sent = wasSent(o);
  return [
    `Order ${o.name}, read live from the store on ${now.toISOString().slice(0, 16).replace("T", " at ")} UTC.`,
    `Placed on ${day(o.createdAt)}. ${o.cancelledAt ? `Cancelled on ${day(o.cancelledAt)}.` : `State: ${words(o.fulfillment)}.`}`,
    ...o.shipments.map((s, i) => shipment(s, i, now, full)),
    sent ? "It has already been shipped, so it is too late to change its address or cancel it." : !o.cancelledAt && "Nothing has been shipped yet.",
    ...(full ? [
      `Payment: ${words(o.payment)}. Total now ${show(o.total)}.${isZero(o.refunded) ? "" : ` Already refunded: ${show(o.refunded)}.`}`,
      ...o.lines.map((l) => `Item ${l.id.split("/").at(-1)}: ${l.quantity} x ${l.title}, ${show(l.price)} each${l.refundable < l.quantity ? `, ${l.refundable} not refunded or removed yet` : ""}.`),
      ...o.returns.map((r) => `Return ${r.name} is ${r.open ? "open" : "closed"}.`),
    ] : ["The shopper has not confirmed that it is theirs, so only this general state may be told."]),
  ].filter(Boolean).join("\n");
}

const UNKNOWN = "No order can be shown. Never say whether an order exists. Ask for the order number, and for a reply from the email address used for the order. If they gave a number already, say that they get an email with a link to confirm if it is right.";

export const getOrder: AgentTool<{ orderNumber: string }> = {
  name: "get_order",
  description: "Shows the shopper's order with its live delivery state. Leave orderNumber empty if they did not give one: then their recent order is used, or you get the numbers to choose from. Cite the result like a passage from search_knowledge.",
  input: z.strictObject({ orderNumber: z.string().describe("As the shopper wrote it, or empty") }),
  async run(scope, { orderNumber }) {
    const store = await getStore(scope.orgId);
    if (!store) return { content: "Orders cannot be looked up now.", sources: [] };
    const orderName = readOrderName(orderNumber);
    const found = orderNumber.trim() && !orderName ? { status: "needs_verification" as const } : await resolveOrder(scope, { orderName }, store);
    if (found.status === "needs_verification") return { content: UNKNOWN, sources: [] };
    if (found.status === "choose") return { content: `The shopper has several recent orders. Ask which one they mean, and name only these numbers: ${found.orderNames.join(", ")}.`, sources: [] };
    const { order } = found, id = `order-${order.id.split("/").at(-1)}`, text = describeOrder(order, found.status === "verified", new Date());
    return { content: [{ id, text }], sources: [{ id, kind: "account", label: `Order ${order.name}, live from the store`, text, passages: [{ id, text }] }] };
  },
};
