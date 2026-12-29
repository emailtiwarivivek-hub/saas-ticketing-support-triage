import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { isShop } from "./api";

// https://shopify.dev/docs/apps/build/webhooks/subscribe/https and .../build/compliance/privacy-law-compliance, checked 2026-12-28

export const PRIVACY_TOPICS = ["customers/data_request", "customers/redact", "shop/redact"] as const;
const TOPICS = ["app/uninstalled", ...PRIVACY_TOPICS] as const;
const id = z.union([z.number(), z.string()]).transform((v) => `gid://shopify/Order/${String(v).replace(/\D/g, "")}`);
const body = z.object({
  customer: z.object({ email: z.string().nullish() }).nullish(), orders_requested: z.array(id).nullish(), orders_to_redact: z.array(id).nullish(),
});
export type ShopEvent = { topic: (typeof TOPICS)[number]; shop: string; deliveryId: string; email: string | null; orders: string[] };

/** Null means it must not be trusted. "ignored" is a genuine one about something we do not use. */
export function readWebhook(raw: Buffer, headers: Headers, secret: string | undefined): ShopEvent | "ignored" | null {
  const given = Buffer.from(headers.get("x-shopify-hmac-sha256") ?? "", "base64");
  if (!secret) return null;
  const expected = createHmac("sha256", secret).update(raw).digest();
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const topic = TOPICS.find((t) => t === headers.get("x-shopify-topic")), shop = headers.get("x-shopify-shop-domain")?.toLowerCase() ?? "", deliveryId = headers.get("x-shopify-webhook-id");
  let parsed: unknown;
  try { parsed = JSON.parse(raw.toString()); } catch { return null; }
  const read = body.safeParse(parsed);
  if (!topic) return "ignored";
  if (!isShop(shop) || !deliveryId || !read.success) return null;
  return { topic, shop, deliveryId, email: read.data.customer?.email?.trim().toLowerCase() || null, orders: read.data.orders_requested ?? read.data.orders_to_redact ?? [] };
}
