import { createHash, timingSafeEqual } from "node:crypto";
import { findOrgBySlug } from "../../../../auth/orgs";
import { envelope, parseRecipient } from "../../../../connectors/email/parse";
import { cleanJson, storeInbound } from "../../../../connectors/email/store";
import { withTenant } from "../../../../db/tenant";
import { env } from "../../../../env";

const digest = (s: string) => createHash("sha256").update(s).digest();
const expected = digest(
  `Basic ${Buffer.from(`${env.POSTMARK_WEBHOOK_USER}:${env.POSTMARK_WEBHOOK_PASSWORD}`).toString("base64")}`);

/** Stores the email and queues its job in one transaction; any failure makes Postmark retry. */
export async function POST(request: Request): Promise<Response> {
  if (!timingSafeEqual(digest(request.headers.get("authorization") ?? ""), expected))
    return new Response("Unauthorized", { status: 401 });

  const body = await request.json().catch(() => null);
  const payload = cleanJson(body);
  const mail = envelope.safeParse(payload);
  if (!mail.success) return new Response("Not an inbound email", { status: 400 });

  const recipient = parseRecipient(mail.data.OriginalRecipient);
  const org = recipient && (await findOrgBySlug(recipient.orgSlug));
  // Postmark stops retrying on 403.
  if (!org) return new Response("Unknown address", { status: 403 });

  await withTenant(org.id, (tx) => storeInbound(tx, org.id, mail.data.MessageID, payload));
  return new Response("OK");
}
