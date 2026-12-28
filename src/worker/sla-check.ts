import { and, eq } from "drizzle-orm";
import { audit } from "../core/audit";
import { NotFoundError } from "../core/errors";
import { lockTicket } from "../core/tickets";
import { tickets } from "../db/schema";
import { withTenant } from "../db/tenant";
import { enqueue, type Jobs } from "./queue";

export async function checkSla(job: Jobs["sla-check"], now: Date): Promise<void> {
  const { orgId, ticketId, kind } = job;
  await withTenant(orgId, async (tx) => {
    const ticket = await lockTicket(tx, orgId, ticketId).catch((e) => {
      if (e instanceof NotFoundError) return null;
      throw e;
    });
    // Solved tickets are paused too. Ending a pause queues a new check.
    if (!ticket || ticket.pausedAt) return;
    const first = kind === "first_response";
    if (first ? ticket.firstRespondedAt || ticket.firstResponseBreachedAt : ticket.resolutionBreachedAt) return;
    const dueAt = first ? ticket.firstResponseDueAt : ticket.resolutionDueAt;
    if (dueAt > now) return enqueue(tx, "sla-check", job, { startAfter: dueAt });
    await tx.update(tickets).set(first ? { firstResponseBreachedAt: now } : { resolutionBreachedAt: now })
      .where(and(eq(tickets.orgId, orgId), eq(tickets.id, ticketId)));
    await audit(tx, orgId, ticketId, { type: "system", id: null }, "sla.breached", { kind, dueAt: dueAt.toISOString() });
  });
}
