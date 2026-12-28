import { messages, type tickets } from "../db/schema";
import type { Tx } from "../db/tenant";
import { enqueue } from "../worker/queue";

type Ticket = Pick<typeof tickets.$inferSelect, "id" | "orgId" | "source">;

/** Sends a saved message the way its ticket needs: by email, or through the system that owns the ticket. */
export async function deliver(tx: Tx, ticket: Ticket, messageId: string, startAfter?: Date): Promise<void> {
  const { orgId } = ticket;
  if (ticket.source === "native") await enqueue(tx, "send-reply", { orgId, messageId }, { startAfter });
  else await enqueue(tx, "write-back", { orgId, ticketId: ticket.id, messageId }, { startAfter });
}

/** Tells teammates who work in the system that owns the ticket. Our own screens show these things in their own way. */
export async function noteForStaff(tx: Tx, ticket: Ticket, bodyText: string, now: Date): Promise<void> {
  if (ticket.source === "native") return;
  const [{ id }] = await tx.insert(messages).values({
    orgId: ticket.orgId, ticketId: ticket.id, kind: "note", isAutomated: true, delivery: "queued", bodyText, createdAt: now }).returning({ id: messages.id });
  await deliver(tx, ticket, id);
}
