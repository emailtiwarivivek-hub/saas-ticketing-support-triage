import { and, eq, inArray } from "drizzle-orm";
import { ConnectionLostError } from "../connectors/errors";
import { getHelpdesk } from "../connectors/helpdesk";
import { orgsWith } from "../db/org-lookup";
import { connections, tickets } from "../db/schema";
import { withTenant } from "../db/tenant";
import { enqueue, type Jobs } from "./queue";

const HISTORY_MS = 90 * 86_400_000;

/** Asks Zendesk what changed, in case a webhook never came. The first time, this copies the last 90 days. */
export async function reconcile(job: Jobs["reconcile"] | null): Promise<void> {
  // A scheduled job arrives without data.
  if (job?.orgId) return catchUp(job.orgId);
  for (const each of await orgsWith("zendesk")) {
    try {
      await catchUp(each);
    } catch (e) {
      // One organisation's trouble must not stop the others.
      if (!(e instanceof ConnectionLostError)) console.error("reconcile failed", { orgId: each, error: e instanceof Error ? e.name : "unknown" });
    }
  }
}

async function catchUp(orgId: string): Promise<void> {
  const connected = await getHelpdesk(orgId, true);
  if (!connected) return;
  const { helpdesk, startedAt } = connected, { connectionId } = helpdesk;
  const thisConnection = and(eq(connections.orgId, orgId), eq(connections.id, connectionId));
  for (let done = false; !done;) {
    const [{ cursor }] = await withTenant(orgId, (tx) => tx.select({ cursor: connections.syncCursor }).from(connections).where(thisConnection));
    const page = await helpdesk.listChangedSince(cursor, new Date(startedAt.getTime() - HISTORY_MS));
    // The place in the list is saved together with the jobs, so nothing is skipped if this stops halfway.
    await withTenant(orgId, async (tx) => {
      const ids = page.changes.map((c) => c.externalId);
      const seen = new Map((ids.length ? await tx.select({ id: tickets.externalId, at: tickets.externalUpdatedAt }).from(tickets)
        .where(and(eq(tickets.orgId, orgId), eq(tickets.connectionId, connectionId), inArray(tickets.externalId, ids))) : []).map((t) => [t.id, t.at]));
      for (const { externalId, updatedAt } of page.changes)
        if (!(seen.get(externalId)! >= updatedAt)) await enqueue(tx, updatedAt < startedAt ? "sync-history" : "sync-ticket", { orgId, externalId });
      await tx.update(connections).set({ syncCursor: page.next }).where(thisConnection);
    });
    done = page.done;
  }
}
