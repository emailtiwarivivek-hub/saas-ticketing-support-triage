import { activeConnection } from "./connections";
import { JiraTracker } from "./jira/client";
import { LinearTracker } from "./linear/client";

export type ExternalIssue = { externalId: string; key: string; url: string; title: string; state: "open" | "completed" | "cancelled" };
export interface IssueTracker {
  readonly connectionId: string;
  /** `idempotencyKey` is a random UUID. Creating twice with the same one fails the second time. */
  createIssue(input: { title: string; body: string; idempotencyKey: string }): Promise<ExternalIssue>;
  findByIdempotencyKey(key: string): Promise<ExternalIssue | null>;
  search(query: string): Promise<ExternalIssue[]>;
  getIssue(externalId: string): Promise<ExternalIssue | null>;
  /** One entry on the issue, updated in place. `url` identifies it. */
  showTicketCount(externalId: string, count: number, url: string): Promise<void>;
}

/** Every tracker that works: not those that need attention, or where no team is chosen. */
export async function listTrackers(orgId: string): Promise<IssueTracker[]> {
  const linear = await activeConnection(orgId, "linear"), jira = await activeConnection(orgId, "jira");
  return [
    ...(linear?.settings.teamId ? [new LinearTracker(orgId, linear.id, linear.settings.teamId)] : []),
    ...(jira?.settings.teamId ? [new JiraTracker(orgId, jira, jira.settings.teamId)] : []),
  ];
}
/** Where new issues go: Linear if both are connected. */
export const getTracker = async (orgId: string): Promise<IssueTracker | null> => (await listTrackers(orgId))[0] ?? null;
