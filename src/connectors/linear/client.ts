import { z } from "zod";
import { withTenant } from "../../db/tenant";
import { env } from "../../env";
import { accessToken, needsAttention } from "../connections";
import { ConnectionLostError, ServiceRejectedError, ServiceUnavailableError } from "../errors";
import type { ExternalIssue, IssueTracker } from "../issue-tracker";

/** One request. Returns "unauthorized" instead of throwing, so callers can renew the token. */
async function request<T>(token: string, query: string, variables: object, schema: z.ZodType<T>): Promise<T | "unauthorized"> {
  const response = await fetch(`${env.LINEAR_API_URL}/graphql`, {
    method: "POST", signal: AbortSignal.timeout(10_000),
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ query, variables }),
  }).catch(() => { throw new ServiceUnavailableError("network"); });
  if (response.status === 401) return "unauthorized";
  if (response.status === 429 || response.status >= 500) throw new ServiceUnavailableError(String(response.status));
  const body = await response.json().catch(() => null) as { data?: unknown; errors?: { extensions?: { code?: string } }[] } | null;
  if (!body) throw new ServiceUnavailableError("not json");
  if (body.errors?.length) {
    // The message could quote the ticket, so only the code is kept.
    const code = body.errors[0].extensions?.code ?? "unknown";
    if (code === "AUTHENTICATION_ERROR") return "unauthorized";
    if (code === "RATELIMITED") throw new ServiceUnavailableError(code);
    throw new ServiceRejectedError(code);
  }
  return schema.parse(body.data);
}

const nodes = <T extends z.ZodType>(item: T) => z.object({ nodes: z.array(item) });
const issueNode = z.object({
  id: z.string(), identifier: z.string(), url: z.url({ protocol: /^https$/ }), title: z.string(), state: z.object({ type: z.string() }) });
const FIELDS = "id identifier url title state { type }";
const toIssue = (n: z.infer<typeof issueNode>): ExternalIssue => ({
  externalId: n.id, key: n.identifier, url: n.url, title: n.title,
  state: n.state.type === "completed" ? "completed" : ["canceled", "duplicate"].includes(n.state.type) ? "cancelled" : "open",
});

export class LinearTracker implements IssueTracker {
  constructor(private orgId: string, readonly connectionId: string, private teamId: string) {}

  private async query<T>(query: string, variables: object, schema: z.ZodType<T>): Promise<T> {
    const { orgId, connectionId } = this;
    const token = await accessToken(orgId, connectionId);
    let result = await request(token, query, variables, schema);
    if (result === "unauthorized") result = await request(await accessToken(orgId, connectionId, token), query, variables, schema);
    if (result !== "unauthorized") return result;
    await withTenant(orgId, (tx) => needsAttention(tx, orgId, connectionId));
    throw new ConnectionLostError();
  }

  // Linear accepts our own ID for a new issue, and refuses to use one twice.
  async createIssue(input: { title: string; body: string; idempotencyKey: string }): Promise<ExternalIssue> {
    const { issueCreate } = await this.query(
      `mutation($input: IssueCreateInput!) { issueCreate(input: $input) { issue { ${FIELDS} } } }`,
      { input: { id: input.idempotencyKey, teamId: this.teamId, title: input.title, description: input.body } },
      z.object({ issueCreate: z.object({ issue: issueNode }) }));
    return toIssue(issueCreate.issue);
  }

  // A filter, because asking for one missing issue is an error rather than an empty answer.
  async getIssue(externalId: string): Promise<ExternalIssue | null> {
    const { issues } = await this.query(
      `query($id: ID!) { issues(filter: { id: { eq: $id } }, first: 1, includeArchived: true) { nodes { ${FIELDS} } } }`,
      { id: externalId }, z.object({ issues: nodes(issueNode) }));
    return issues.nodes[0] ? toIssue(issues.nodes[0]) : null;
  }
  findByIdempotencyKey(key: string) { return this.getIssue(key); }

  async search(term: string): Promise<ExternalIssue[]> {
    const { searchIssues } = await this.query(
      `query($term: String!) { searchIssues(term: $term, first: 8) { nodes { ${FIELDS} } } }`, { term }, z.object({ searchIssues: nodes(issueNode) }));
    return searchIssues.nodes.map(toIssue);
  }

  // Linear updates an attachment that has the same URL, where a comment would pile up.
  async showTicketCount(externalId: string, count: number, url: string): Promise<void> {
    await this.query(`mutation($input: AttachmentCreateInput!) { attachmentCreate(input: $input) { success } }`,
      { input: { issueId: externalId, url, title: `${count} support ${count === 1 ? "ticket" : "tickets"}` } },
      z.object({ attachmentCreate: z.object({ success: z.literal(true) }) }));
  }
}

/** Which workspace a new token belongs to. */
export async function readWorkspace(token: string) {
  const team = z.object({ id: z.string(), name: z.string() });
  const result = await request(token, "{ organization { id name } teams(first: 250) { nodes { id name } } }", {},
    z.object({ organization: team, teams: nodes(team) }));
  if (result === "unauthorized") throw new ServiceUnavailableError("new token refused");
  const teams = result.teams.nodes;
  return { externalOrgId: result.organization.id,
    settings: { workspace: result.organization.name, teams, teamId: teams.length === 1 ? teams[0].id : null } };
}
