import { createHmac } from "node:crypto";

export const JIRA_SITE = "acme.atlassian.net", CLOUD_ID = "cloud-1";
type Issue = { id: string; key: string; project: string; summary: string; description: unknown; labels: string[]; category: string; resolution: string | null; links: { globalId: string; object: { title: string } }[] };

/** An in-memory Jira Cloud site that answers the requests we make. */
export class FakeJira {
  issues: Issue[] = [];
  webhooks: { id: number; jqlFilter: string }[] = [];
  projects = [{ id: "10000", key: "IT", name: "IT work" }];
  issueTypes = [{ id: "1", name: "Sub-task", subtask: true }, { id: "2", name: "Task", subtask: false }, { id: "3", name: "Bug", subtask: false }];
  /** Fields this site insists on, by ID, with their name. */
  required: Record<string, string> = {};
  /** What new webhooks and renewals answer: "refused" as when the app may not have more. */
  webhookAnswer: "ok" | "refused" = "ok";
  private next = 10_001;

  add(o: { summary?: string; labels?: string[]; project?: string; description?: unknown } = {}): Issue {
    const id = String(this.next++);
    const issue = { id, key: `IT-${this.issues.length + 1}`, project: o.project ?? "10000", summary: o.summary ?? "Export fails", description: o.description, labels: o.labels ?? [], category: "new", resolution: null, links: [] };
    this.issues.push(issue);
    return issue;
  }
  finish(id: string, resolution: string | null = "Done") { Object.assign(this.issues.find((i) => i.id === id)!, { category: "done", resolution }); }

  /** What Jira would send us about an issue. */
  event(id: string, o: { delivery?: string; secret?: string; type?: string; site?: string; at?: number; claims?: object; alg?: string } = {}) {
    const part = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url"), now = Math.floor(Date.now() / 1000);
    const signed = `${part({ alg: o.alg ?? "HS256", typ: "JWT" })}.${part({ iss: "client", iat: now, exp: now + 180, ...o.claims })}`;
    return {
      body: JSON.stringify({ timestamp: o.at ?? Date.now(), webhookEvent: o.type ?? "jira:issue_updated", matchedWebhookIds: [1],
        issue: { id, self: `https://${o.site ?? JIRA_SITE}/rest/api/2/${id}`, fields: { summary: "SECRET" } } }),
      headers: { authorization: `Bearer ${signed}.${createHmac("sha256", o.secret ?? "jira-secret").update(signed).digest("base64url")}`, "x-atlassian-webhook-identifier": o.delivery ?? "d1" },
    };
  }

  answer(method: string, path: string, body: Record<string, unknown> | null): Response {
    const json = (value: unknown, status = 200) => Response.json(value, { status });
    if (path === "/oauth/token") return json({ access_token: "new", refresh_token: "r2", expires_in: 3600 });
    if (path === "/oauth/token/accessible-resources") return json([{ id: "cloud-other", url: "https://other.atlassian.net" }, { id: CLOUD_ID, url: `https://${JIRA_SITE}` }]);
    const url = new URL(path.replace(`/ex/jira/${CLOUD_ID}/rest/api/3`, ""), "http://x"), [, kind, id, more, types, type] = url.pathname.split("/");
    if (kind === "project") return json({ isLast: true, values: this.projects });
    if (kind === "webhook") {
      if (method === "DELETE") { this.webhooks = this.webhooks.filter((w) => !(body!.webhookIds as number[]).includes(w.id)); return new Response(null, { status: 202 }); }
      if (method === "PUT") return this.webhookAnswer === "ok" ? json({ expirationDate: new Date(Date.now() + 30 * 86_400_000).toISOString().replace("Z", "+0000") }) : json({ errorMessages: ["no"] }, 400);
      if (this.webhookAnswer === "refused") return json({ webhookRegistrationResult: [{ errors: ["Too many"] }] });
      const webhook = { id: this.next++, jqlFilter: (body!.webhooks as { jqlFilter: string }[])[0].jqlFilter };
      this.webhooks.push(webhook);
      return json({ webhookRegistrationResult: [{ createdWebhookId: webhook.id }] });
    }
    if (kind === "search") {
      const jql = String(body!.jql), label = /^labels = "(.+)"$/.exec(jql)?.[1], words = /text ~ "(.+)"$/.exec(jql)?.[1].toLowerCase().split(" or ") ?? [];
      return json({ issues: this.issues.filter((i) => label ? i.labels.includes(label) : words.some((w) => i.summary.toLowerCase().includes(w))).map(show) });
    }
    if (id === "createmeta") return type ? json({ fields: Object.entries(this.required).map(([fieldId, name]) => ({ fieldId, name, required: true })) }) : types ? json({ issueTypes: this.issueTypes }) : json({});
    if (kind === "issue" && !id) {
      if (Object.keys(this.required).length) return json({ errorMessages: [], errors: Object.fromEntries(Object.keys(this.required).map((f) => [f, "SECRET is required."])) }, 400);
      const f = body!.fields as { summary: string; labels: string[]; description: unknown; project: { id: string } };
      const made = this.add({ summary: f.summary, labels: f.labels, description: f.description, project: f.project.id });
      return json({ id: made.id, key: made.key }, 201);
    }
    const issue = this.issues.find((i) => i.id === id);
    if (!issue) return json({ errorMessages: ["Issue does not exist"] }, 404);
    if (more === "remotelink") {
      const link = body as Issue["links"][number];
      issue.links = [...issue.links.filter((l) => l.globalId !== link.globalId), link];
      return json({ id: 1 }, 201);
    }
    return json(show(issue));
  }
}
const show = (i: Issue) => ({ id: i.id, key: i.key, fields: { summary: i.summary, status: { statusCategory: { key: i.category } }, resolution: i.resolution === null ? null : { name: i.resolution } } });
