import { readWebhook } from "../../../../connectors/jira/webhook";
import { findOrg } from "../../../../db/org-lookup";
import { webhookEvents } from "../../../../db/schema";
import { withTenant } from "../../../../db/tenant";
import { env } from "../../../../env";
import { enqueue } from "../../../../worker/queue";
import { readBody } from "../../read-body";

/** Any failure makes Jira send it again. */
export async function POST(request: Request): Promise<Response> {
  const raw = (await readBody(request, 5_000_000))?.toString();
  if (raw === undefined) return new Response("Too large", { status: 413 });
  const event = readWebhook(raw, request.headers.get("authorization"), env.JIRA_CLIENT_SECRET, new Date());
  if (!event) return new Response("Unauthorized", { status: 401 });
  const org = await findOrg("jira", event.site);
  // Nobody here uses this site any more, so sending it again would not help.
  if (!org) return new Response("OK");
  const deliveryId = request.headers.get("x-atlassian-webhook-identifier") ?? `${event.issueId}-${event.timestamp}`;
  await withTenant(org.orgId, async (tx) => {
    const [saved] = await tx.insert(webhookEvents)
      .values({ orgId: org.orgId, provider: "jira", deliveryId, payload: { type: event.type, id: event.issueId } })
      .onConflictDoNothing().returning({ id: webhookEvents.id });
    if (saved) await enqueue(tx, "issue-changed", { orgId: org.orgId, eventId: saved.id });
  });
  return new Response("OK");
}
