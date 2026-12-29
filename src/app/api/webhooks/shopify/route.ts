import { onUninstalled } from "../../../../connectors/connections";
import { readWebhook } from "../../../../connectors/shopify/webhook";
import { findContact } from "../../../../core/erase";
import { findOrg } from "../../../../db/org-lookup";
import { webhookEvents } from "../../../../db/schema";
import { withTenant } from "../../../../db/tenant";
import { env } from "../../../../env";
import { enqueue } from "../../../../worker/queue";
import { readBody } from "../../read-body";

/** Uninstalling, and the three privacy requests that Shopify requires every app to handle. Any failure makes Shopify send it again. */
export async function POST(request: Request): Promise<Response> {
  const raw = await readBody(request, 1_000_000);
  if (!raw) return new Response("Too large", { status: 413 });
  const event = readWebhook(raw, request.headers, env.SHOPIFY_CLIENT_SECRET);
  if (!event) return new Response("Unauthorized", { status: 401 });
  // Uninstalling already removed everything from the store, two days before Shopify asks for it with shop/redact.
  if (event === "ignored" || event.topic === "shop/redact") return new Response("OK");
  const org = await findOrg("shopify", event.shop);
  if (!org) return new Response("OK");
  const { orgId } = org, { topic, deliveryId, email, orders } = event;
  if (topic === "app/uninstalled") {
    await onUninstalled(orgId, org.targetId);
    return new Response("OK");
  }
  await withTenant(orgId, async (tx) => {
    // Only our own ID for the person is saved, not the address in the request.
    const contact = email ? await findContact(tx, orgId, email) : null;
    const [saved] = await tx.insert(webhookEvents).values({ orgId, provider: "shopify", deliveryId, payload: { topic, contactId: contact?.id ?? null, orders } })
      .onConflictDoNothing().returning({ id: webhookEvents.id });
    if (saved) await enqueue(tx, "shop-privacy", { orgId, eventId: saved.id });
  });
  return new Response("OK");
}
