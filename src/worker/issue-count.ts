import { and, count, eq } from "drizzle-orm";
import { getTracker } from "../connectors/issue-tracker";
import { issueLinks, issues } from "../db/schema";
import { withTenant } from "../db/tenant";
import { env } from "../env";
import type { Jobs } from "./queue";

/** Shows on the issue how many tickets it affects. */
export async function showIssueCount({ orgId, issueId }: Jobs["issue-count"]): Promise<void> {
  const tracker = await getTracker(orgId);
  if (!tracker) return;
  const [issue] = await withTenant(orgId, (tx) => tx.select({ externalId: issues.externalId, connectionId: issues.connectionId, tickets: count() })
    .from(issues).innerJoin(issueLinks, and(eq(issueLinks.orgId, issues.orgId), eq(issueLinks.issueId, issues.id)))
    .where(and(eq(issues.orgId, orgId), eq(issues.id, issueId))).groupBy(issues.id));
  if (issue?.connectionId !== tracker.connectionId) return;
  await tracker.showTicketCount(issue.externalId, issue.tickets, new URL(`/fixes?issue=${issueId}`, env.APP_URL).href);
}
