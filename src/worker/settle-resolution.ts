import { and, eq } from "drizzle-orm";
import { latestResolution, recordResolution } from "../core/resolution";
import { tickets } from "../db/schema";
import { withTenant } from "../db/tenant";
import type { Jobs } from "./queue";

/** Seven days without an answer. */
export async function settleResolution({ orgId, ticketId, resolutionId }: Jobs["settle-resolution"], now: Date): Promise<void> {
  await withTenant(orgId, async (tx) => {
    // Not lockTicket: an erased ticket still settles, so that results add up.
    await tx.select({ id: tickets.id }).from(tickets).where(and(eq(tickets.orgId, orgId), eq(tickets.id, ticketId))).for("update");
    if ((await latestResolution(tx, orgId, ticketId))?.id === resolutionId) await recordResolution(tx, orgId, ticketId, "timeout", now);
  });
}
