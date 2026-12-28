import { inboundEmails } from "../../db/schema";
import type { Tx } from "../../db/tenant";
import { enqueue } from "../../worker/queue";

/** Postgres refuses NUL characters and broken surrogate pairs, and one of them must not lose the email. */
export const cleanJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (_key, v: unknown) =>
  typeof v === "string" ? v.replaceAll("\0", "").toWellFormed() : v));

/** Stores a cleaned message and queues its job. The same provider ID again does nothing. */
export async function storeInbound(tx: Tx, orgId: string, providerMessageId: string, payload: unknown): Promise<void> {
  const [stored] = await tx.insert(inboundEmails).values({ orgId, providerMessageId, payload })
    .onConflictDoNothing().returning({ id: inboundEmails.id });
  if (stored) await enqueue(tx, "process-inbound", { orgId, inboundId: stored.id });
}
