import { z } from "zod";
import { withTenant } from "../../db/tenant";
import { accessToken, needsAttention, type ConnectionView } from "../connections";
import { ConnectionLostError, ServiceRejectedError } from "../errors";
import type { ExternalIssue, IssueTracker } from "../issue-tracker";
import { call, JiraFieldsError } from "./api";
import { toDocument } from "./document";

// https://developer.atlassian.com/cloud/jira/platform/rest/v3/, checked 2026-12-28

const issueSchema = z.object({
  id: z.string(), key: z.string(),
  fields: z.object({ summary: z.string(), status: z.object({ statusCategory: z.object({ key: z.string() }) }), resolution: z.object({ name: z.string() }).nullish() }),
});
const FIELDS = ["summary", "status", "resolution"];
// Each Jira site names its own resolutions, so this looks for the usual words.
const NOT_FIXED = /\b(won'?t|will not|wont|duplicate|declined|cancell?ed|rejected|invalid|obsolete|abandoned|not (a bug|reproducible|to be fixed)|cannot reproduce|works as)\b/i;

export class JiraTracker implements IssueTracker {
  readonly connectionId: string;
  constructor(private orgId: string, private connection: ConnectionView, private projectId: string) { this.connectionId = connection.id; }

  private async ask(path: string, options?: Parameters<typeof call>[3]): Promise<unknown | null> {
    const { orgId, connectionId } = this, cloudId = this.connection.settings.cloudId!;
    const token = await accessToken(orgId, connectionId);
    let answer = await call(cloudId, token, path, options);
    if (answer === "unauthorized") answer = await call(cloudId, await accessToken(orgId, connectionId, token), path, options);
    if (answer !== "unauthorized") return answer;
    await withTenant(orgId, (tx) => needsAttention(tx, orgId, connectionId));
    throw new ConnectionLostError();
  }

  private toIssue(raw: unknown): ExternalIssue {
    const { id, key, fields } = issueSchema.parse(raw), done = fields.status.statusCategory.key === "done";
    return { externalId: id, key, title: fields.summary, url: `https://${this.connection.account}/browse/${encodeURIComponent(key)}`,
      state: !done ? "open" : NOT_FIXED.test((fields.resolution?.name ?? "").replaceAll("’", "'")) ? "cancelled" : "completed" };
  }

  // Jira has no key against creating something twice, so ours is a label. Retries look for it first.
  async createIssue({ title, body, idempotencyKey }: { title: string; body: string; idempotencyKey: string }): Promise<ExternalIssue> {
    const project = encodeURIComponent(this.projectId);
    const { issueTypes } = z.object({ issueTypes: z.array(z.object({ id: z.string(), name: z.string(), subtask: z.boolean().default(false) })) })
      .parse(await this.ask(`/issue/createmeta/${project}/issuetypes?maxResults=100`) ?? { issueTypes: [] });
    const type = issueTypes.find((t) => /^bug$/i.test(t.name)) ?? issueTypes.find((t) => !t.subtask);
    if (!type) throw new ServiceRejectedError("no issue type", "We cannot create issues in this Jira project. Check the project and our access to it.");
    try {
      const { id } = z.object({ id: z.string() }).parse(await this.ask("/issue", { method: "POST", body: { fields: {
        project: { id: this.projectId }, issuetype: { id: type.id }, summary: title.replace(/\s+/g, " ").slice(0, 255), description: toDocument(body), labels: [labelFor(idempotencyKey)] } } }));
      return (await this.getIssue(id))!;
    } catch (e) {
      if (!(e instanceof JiraFieldsError) || !e.fields.length) throw e;
      const meta = z.object({ fields: z.array(z.object({ fieldId: z.string(), name: z.string() })) }).safeParse(await this.ask(`/issue/createmeta/${project}/issuetypes/${encodeURIComponent(type.id)}?maxResults=200`));
      const names = e.fields.map((f) => meta.data?.fields.find((m) => m.fieldId === f)?.name ?? f);
      throw new ServiceRejectedError("400", `Jira asks for something we do not fill in, for "${type.name}": ${names.join(", ")}. A Jira admin can make this optional or give it a default value.`);
    }
  }
  // shortcut: Jira's search can lag a few seconds behind, so a retry within that time could create a second issue. Retries wait 15 seconds or more.
  async findByIdempotencyKey(key: string) { return (await this.find(`labels = "${labelFor(key)}"`))[0] ?? null; }

  async getIssue(externalId: string): Promise<ExternalIssue | null> {
    const raw = await this.ask(`/issue/${encodeURIComponent(externalId)}?fields=${FIELDS.join(",")}`);
    return raw === null ? null : this.toIssue(raw);
  }

  async search(query: string): Promise<ExternalIssue[]> {
    // Only letters and digits, so nothing in a ticket can change the search.
    const words = [...new Set(query.match(/[\p{L}\p{N}]{3,}/gu) ?? [])].filter((w) => !/^(and|or|not)$/i.test(w)).slice(0, 12);
    return words.length ? this.find(`project = ${JSON.stringify(this.projectId)} AND text ~ "${words.join(" OR ")}"`) : [];
  }
  private async find(jql: string): Promise<ExternalIssue[]> {
    const found = z.object({ issues: z.array(z.unknown()) }).parse(await this.ask("/search/jql", { method: "POST", body: { jql, fields: FIELDS, maxResults: 8 } }) ?? { issues: [] });
    return found.issues.map((i) => this.toIssue(i));
  }

  // The same globalId updates the link that is already there.
  async showTicketCount(externalId: string, count: number, url: string): Promise<void> {
    await this.ask(`/issue/${encodeURIComponent(externalId)}/remotelink`, { method: "POST", body: { globalId: url, object: { url, title: `${count} support ${count === 1 ? "ticket" : "tickets"}` } } });
  }
}
const labelFor = (key: string) => `support-desk-${key}`;
