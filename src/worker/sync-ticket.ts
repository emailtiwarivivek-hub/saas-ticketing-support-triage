import { getHelpdesk } from "../connectors/helpdesk";
import { hasUnconfirmed, saveExternalTicket } from "../core/mirror";
import { withTenant } from "../db/tenant";
import type { Jobs } from "./queue";

/** Reads one ticket again and makes our copy match. Safe to run late, twice or in any order. */
export async function syncTicket({ orgId, externalId }: Jobs["sync-ticket"], background = false): Promise<void> {
  const connected = await getHelpdesk(orgId, background);
  if (!connected) return;
  const { helpdesk, startedAt } = connected, { connectionId } = helpdesk;
  const ticket = await helpdesk.getTicket(externalId);
  // Asked after reading the comments: one of ours among them was already marked as being sent.
  const unsure = ticket && await withTenant(orgId, (tx) => hasUnconfirmed(tx, orgId, connectionId, externalId));
  const own = unsure ? await helpdesk.ownComments(externalId) : new Map<string, string>();
  await withTenant(orgId, (tx) => saveExternalTicket(tx, orgId, { connectionId, startedAt, externalId, ticket, own, now: new Date() }));
}
