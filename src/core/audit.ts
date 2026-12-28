import { auditEvents } from "../db/schema";
import type { Tx } from "../db/tenant";

export type Actor = { type: "user" | "contact" | "system"; id: string | null };

/** `data` holds changed values and IDs, never message text. */
export async function audit(
  tx: Tx, orgId: string, ticketId: string | null, actor: Actor, action: string, data: Record<string, unknown> = {},
): Promise<void> {
  await tx.insert(auditEvents).values({ orgId, ticketId, actorType: actor.type, actorId: actor.id, action, data });
}
