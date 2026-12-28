import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

// https://developer.zendesk.com/documentation/webhooks/verifying/, checked 2026-12-28

const MAX_AGE_MS = 5 * 60_000;
const schema = z.object({ id: z.string().min(1), type: z.string(), detail: z.object({ id: z.string().regex(/^\d+$/) }) });

/** Checks the signature on the time and raw body, then the age. Null means it must not be trusted. */
export function readWebhook(raw: string, headers: Headers, secret: string | null, now: Date): { id: string; type: string; ticketId: string } | null {
  const signature = headers.get("x-zendesk-webhook-signature"), time = headers.get("x-zendesk-webhook-signature-timestamp");
  if (!secret || !signature || !time) return null;
  const expected = createHmac("sha256", secret).update(time + raw).digest(), given = Buffer.from(signature, "base64");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  if (!(Math.abs(now.getTime() - Date.parse(time)) <= MAX_AGE_MS)) return null;
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return null; }
  const event = schema.safeParse(body);
  return event.success ? { id: event.data.id, type: event.data.type, ticketId: event.data.detail.id } : null;
}
