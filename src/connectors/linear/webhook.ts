import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

const MAX_AGE_MS = 60_000;
const schema = z.object({
  type: z.string(), action: z.string(), organizationId: z.string(), webhookTimestamp: z.number(),
  data: z.object({ id: z.string() }).optional().catch(undefined),
});

/** Checks the signature on the raw body, then its age. Null means it must not be trusted. */
export function readWebhook(raw: string, signature: string | null, secret: string | undefined, now: Date): z.infer<typeof schema> | null {
  if (!secret || !signature) return null;
  const expected = createHmac("sha256", secret).update(raw).digest(), given = Buffer.from(signature, "hex");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return null; }
  const event = schema.safeParse(body);
  return event.success && Math.abs(now.getTime() - event.data.webhookTimestamp) <= MAX_AGE_MS ? event.data : null;
}
