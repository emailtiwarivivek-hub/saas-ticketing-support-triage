import { needsAttention } from "../../../../connectors/connections";
import { readWebhook } from "../../../../connectors/linear/webhook";
import { findOrg } from "../../../../db/org-lookup";
import { webhookEvents } from "../../../../db/schema";
import { withTenant } from "../../../../db/tenant";
import { enqueue } from "../../../../worker/queue";
import { env } from "../../../../env";
import { readBody } from "../../read-body";

/** Any failure makes Linear send it again. */
export async function POST(request: Request): Promise<Response> {
  const raw = (await readBody(request, 1_000_000))?.toString();
  if (raw === undefined) return new Response("Too large", { status: 413 });
  const event = readWebhook(raw, request.headers.get("linear-signature"), env.LINEAR_WEBHOOK_SECRET, new Date());
  if (!event) return new Response("Unauthorized", { status: 401 });
  const deliveryId = request.headers.get("linear-delivery");
  if (!deliveryId) return new Response("No delivery ID", { status: 400 });

  const org = await findOrg("linear", event.organizationId);
  // Nobody here uses this workspace any more, so sending it again would not help.
  if (!org) return new Response("OK");
  await withTenant(org.orgId, async (tx) => {
    const { type, action, data } = event;
    const [saved] = await tx.insert(webhookEvents)
      .values({ orgId: org.orgId, provider: "linear", deliveryId, payload: { type, action, id: data?.id } })
      .onConflictDoNothing().returning({ id: webhookEvents.id });
    if (!saved) return;
    if (type === "Issue") await enqueue(tx, "issue-changed", { orgId: org.orgId, eventId: saved.id });
    if (type === "OAuthApp" && action === "revoked") await needsAttention(tx, org.orgId, org.targetId);
  });
  return new Response("OK");
}
