import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { ConnectionLostError, ServiceRejectedError } from "../../connectors/errors";
import { getTracker, type ExternalIssue } from "../../connectors/issue-tracker";
import { defineAction } from "../../core/define-action";
import { saveLink } from "../../core/issues";
import { issueLinks, issues, tickets, triageResults } from "../../db/schema";
import { withTenant } from "../../db/tenant";
import { env } from "../../env";
import type { Triage } from "../types";

type Linked = { issue: ExternalIssue; connectionId: string };

async function trackerFor(orgId: string) {
  const tracker = await getTracker(orgId);
  if (!tracker) throw new ConnectionLostError();
  return tracker;
}

/** `key` and `title` are for display, and come from the tracker. */
export const linkIssue = defineAction<{ externalId: string; key: string; title: string }, Linked>({
  name: "link_issue",
  params: z.strictObject({ externalId: z.string(), key: z.string(), title: z.string() }),
  describe: (p) => ({ title: `Link this ticket to ${p.key}: ${p.title}` }),
  async policy({ tx, orgId, ticketId }, p) {
    const linked = await tx.select({ id: issues.id }).from(issueLinks)
      .innerJoin(issues, and(eq(issues.orgId, issueLinks.orgId), eq(issues.id, issueLinks.issueId)))
      .where(and(eq(issueLinks.orgId, orgId), eq(issueLinks.ticketId, ticketId), eq(issues.externalId, p.externalId)));
    return linked.length ? { allowed: false, reason: "This ticket is already linked to that issue." } : { allowed: true };
  },
  async execute({ orgId }, p) {
    const tracker = await trackerFor(orgId), issue = await tracker.getIssue(p.externalId);
    if (!issue) throw new ServiceRejectedError("not_found");
    return { issue, connectionId: tracker.connectionId };
  },
  // Linking changes nothing in the tracker, so doing it again is harmless.
  findExisting: async () => null,
  complete: (tx, { orgId, ticketId }, r) => saveLink(tx, orgId, ticketId, r.connectionId, r.issue),
});

export const createIssueParams = z.strictObject({
  title: z.string().describe("The defect in one short line"),
  steps: z.string().describe("Steps to reproduce, one per line"),
  expected: z.string(), actual: z.string(),
  environment: z.string().describe("Browser, version or plan if the customer said so, otherwise empty"),
});
type CreateIssue = z.infer<typeof createIssueParams>;
const body = (p: CreateIssue) => [["Steps", p.steps], ["Expected", p.expected], ["Actual", p.actual], ["Environment", p.environment || "Not given"]]
  .map(([title, text]) => `**${title}**\n${text.slice(0, 4000)}`).join("\n\n");

export const createIssue = defineAction<CreateIssue, Linked>({
  name: "create_issue",
  params: createIssueParams,
  describe: (p) => ({ title: `Create the issue: ${p.title.slice(0, 200)}`, details: `${body(p).replace(/^\*\*(.+)\*\*$/gm, "$1:")}\n\nA link to this ticket is added.` }),
  async policy({ tx, orgId, ticketId }, p) {
    const linked = await tx.select({ id: issueLinks.id }).from(issueLinks).where(and(eq(issueLinks.orgId, orgId), eq(issueLinks.ticketId, ticketId)));
    if (linked.length) return { allowed: false, reason: "This ticket already has an issue." };
    const [latest] = await tx.select({ result: triageResults.result }).from(triageResults)
      .where(and(eq(triageResults.orgId, orgId), eq(triageResults.ticketId, ticketId))).orderBy(desc(triageResults.createdAt)).limit(1);
    const missing = [...(latest?.result as Triage | null)?.missingFields ?? [],
      ...(["title", "steps", "expected", "actual"] as const).filter((f) => !p[f].trim())];
    return missing.length ? { allowed: false, reason: `Ask the customer first for: ${missing.join(", ")}.` } : { allowed: true };
  },
  async execute({ orgId, ticketId }, p, key) {
    const tracker = await trackerFor(orgId);
    const [{ number }] = await withTenant(orgId, (tx) => tx.select({ number: tickets.number }).from(tickets)
      .where(and(eq(tickets.orgId, orgId), eq(tickets.id, ticketId))));
    const issue = await tracker.createIssue({ title: p.title.slice(0, 200), idempotencyKey: key,
      body: `${body(p)}\n\n[Support ticket #${number}](${new URL(`/tickets/${number}`, env.APP_URL).href})` });
    return { issue, connectionId: tracker.connectionId };
  },
  async findExisting({ orgId }, _, key) {
    const tracker = await trackerFor(orgId), issue = await tracker.findByIdempotencyKey(key);
    return issue && { issue, connectionId: tracker.connectionId };
  },
  complete: (tx, { orgId, ticketId }, r) => saveLink(tx, orgId, ticketId, r.connectionId, r.issue),
});
