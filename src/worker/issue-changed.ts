import { and, eq, ne } from "drizzle-orm";
import { ConnectionLostError } from "../connectors/errors";
import { getTracker, type IssueTracker } from "../connectors/issue-tracker";
import { audit } from "../core/audit";
import { orgsWith } from "../db/org-lookup";
import { issues, webhookEvents } from "../db/schema";
import { withTenant } from "../db/tenant";
import type { Jobs } from "./queue";

/** A webhook only says that something changed. The issue is read again, so late or missing webhooks cannot leave a wrong state. */
export async function onIssueChanged({ orgId, eventId }: Jobs["issue-changed"]): Promise<void> {
  const thisEvent = and(eq(webhookEvents.orgId, orgId), eq(webhookEvents.id, eventId));
  const [event] = await withTenant(orgId, (tx) => tx.select().from(webhookEvents).where(thisEvent));
  if (!event || event.processedAt) return;
  const externalId = (event.payload as { id?: string }).id, tracker = await getTracker(orgId);
  if (externalId && tracker) await refresh(orgId, tracker, externalId);
  await withTenant(orgId, (tx) => tx.update(webhookEvents).set({ processedAt: new Date() }).where(thisEvent));
}

/** Once a day, in case a webhook never came. */
export async function checkAllIssues(): Promise<void> {
  for (const orgId of await orgsWith("linear")) {
    const tracker = await getTracker(orgId);
    if (!tracker) continue;
    const known = await withTenant(orgId, (tx) => tx.select({ externalId: issues.externalId }).from(issues)
      .where(and(eq(issues.orgId, orgId), eq(issues.connectionId, tracker.connectionId), ne(issues.state, "cancelled"))));
    try {
      for (const { externalId } of known) await refresh(orgId, tracker, externalId);
    } catch (e) {
      // One organisation's trouble must not stop the others.
      if (!(e instanceof ConnectionLostError)) console.error("daily issue check failed", { orgId, error: e instanceof Error ? e.name : "unknown" });
    }
  }
}

async function refresh(orgId: string, tracker: IssueTracker, externalId: string): Promise<void> {
  await withTenant(orgId, async (tx) => {
    const thisIssue = and(eq(issues.orgId, orgId), eq(issues.connectionId, tracker.connectionId), eq(issues.externalId, externalId));
    // Locked before reading, so an older answer can never replace a newer one.
    const [ours] = await tx.select().from(issues).where(thisIssue).for("update");
    if (!ours) return;
    const now = await tracker.getIssue(externalId), state = now?.state ?? "cancelled";
    await tx.update(issues).set({
      ...(now && { key: now.key, url: now.url, title: now.title }), state,
      completedAt: state === "completed" ? ours.completedAt ?? new Date() : null,
    }).where(thisIssue);
    if (state !== ours.state) await audit(tx, orgId, null, { type: "system", id: null }, "issue.changed", { issueId: ours.id, from: ours.state, to: state });
  });
}
