import { activeConnection } from "./connections";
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

/** Null when nothing is connected, the connection needs attention, or no team is chosen. */
export async function getTracker(orgId: string): Promise<IssueTracker | null> {
  const connection = await activeConnection(orgId, "linear");
  const teamId = connection?.settings.teamId;
  return connection && teamId ? new LinearTracker(orgId, connection.id, teamId) : null;
}
