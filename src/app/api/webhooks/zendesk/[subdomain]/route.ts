import { webhookSecret } from "../../../../../connectors/connections";
import { readWebhook } from "../../../../../connectors/zendesk/webhook";
import { findOrg } from "../../../../../db/org-lookup";
import { webhookEvents } from "../../../../../db/schema";
import { withTenant } from "../../../../../db/tenant";
import { enqueue } from "../../../../../worker/queue";
import { readBody } from "../../../read-body";

/** Any failure makes Zendesk send it again. */
export async function POST(request: Request, { params }: { params: Promise<{ subdomain: string }> }): Promise<Response> {
  const raw = (await readBody(request, 1_000_000))?.toString();
  if (raw === undefined) return new Response("Too large", { status: 413 });
  const org = await findOrg("zendesk", (await params).subdomain);
  const event = org && readWebhook(raw, request.headers, await webhookSecret(org.orgId, org.targetId), new Date());
  if (!event) return new Response("Unauthorized", { status: 401 });
  const { orgId } = org;
  await withTenant(orgId, async (tx) => {
    const [saved] = await tx.insert(webhookEvents)
      .values({ orgId, provider: "zendesk", deliveryId: event.id, payload: { type: event.type, id: event.ticketId }, processedAt: new Date() })
      .onConflictDoNothing().returning({ id: webhookEvents.id });
    // It only says that something changed. The ticket is read again.
    if (saved) await enqueue(tx, "sync-ticket", { orgId, externalId: event.ticketId });
  });
  return new Response("OK");
}
