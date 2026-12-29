import type { Money } from "../core/money";
import { activeConnection } from "./connections";
import { ShopifyStore } from "./shopify/client";

export type RefundStatus = "succeeded" | "pending" | "failed";
export type OrderLine = { id: string; title: string; quantity: number; refundable: number; price: Money; tags: string[] };
export type Shipment = { status: string; sentAt: string; movingSince: string | null; deliveredAt: string | null; expectedAt: string | null; tracking: { company: string; number: string }[] };
/** What we read about an order. Addresses and phone numbers are never asked for, so nothing can repeat them. */
export type Order = {
  id: string; name: string; email: string | null; createdAt: string; updatedAt: string; cancelledAt: string | null;
  total: Money; refunded: Money; payment: string; fulfillment: string; lines: OrderLine[]; shipments: Shipment[];
  refunds: { id: string; note: string; status: RefundStatus }[]; returns: { id: string; name: string; open: boolean; notes: string[] }[];
  /** States of bank disputes about this order. */
  disputes: string[];
  /** False when it has more items, shipments, returns or refunds than we read. */
  complete: boolean;
};
export type OrderSummary = Pick<Order, "id" | "name" | "email" | "createdAt">;
export type RefundLine = { lineItemId: string; quantity: number };
/** `total` and `payments` are the store's own calculation, in the currency the shopper paid in. */
export type RefundQuote = {
  orderId: string; orderUpdatedAt: string; lines: RefundLine[]; total: Money; destination: string;
  payments: { parentId: string; gateway: string; amount: string }[];
};
export type RefundResult = { refundId: string; status: RefundStatus };
/** Items that were sent and can come back. */
export type Returnable = { lineItemId: string; shippedItemId: string; quantity: number };

export interface Store {
  readonly connectionId: string;
  /** Exact order name, or every recent order of an email address, newest first. */
  findOrders(input: { orderName: string } | { email: string }): Promise<OrderSummary[]>;
  getOrder(id: string): Promise<Order | null>;
  calculateRefund(order: Pick<Order, "id" | "updatedAt">, lines: RefundLine[]): Promise<RefundQuote>;
  /** The store pays once per key, however often this is called. */
  refund(quote: RefundQuote, key: string, note: string): Promise<RefundResult>;
  returnable(orderId: string): Promise<Returnable[]>;
  createReturn(orderId: string, items: { shippedItemId: string; quantity: number }[], note: string): Promise<{ returnId: string; name: string }>;
}

/** The connected store, or null when there is none that works. */
export async function getStore(orgId: string): Promise<Store | null> {
  const connection = await activeConnection(orgId, "shopify");
  return connection && new ShopifyStore(orgId, connection.id, connection.account);
}
