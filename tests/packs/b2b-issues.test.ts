import { eq } from "drizzle-orm";
import { ConflictError } from "../../src/core/errors";
import { decide, linkInstead, openProposals } from "../../src/core/actions";
import { matchIssue } from "../../src/agent/match-issue";
import { loadTicket } from "../../src/agent/context";
import { runAgent } from "../../src/agent/pipeline";
import { ModelOutputError } from "../../src/agent/client";
import { actionProposals, drafts, issueLinks, issues } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { showIssueCount } from "../../src/worker/issue-count";
import { runAction } from "../../src/worker/run-action";
import { queuedJobs, resetDb } from "../helpers/db";
import { connect, fakeLinear, node } from "../helpers/linear";
import { calls, FakeModelClient, json, text, triaged } from "../helpers/model";
import { ticketFrom } from "../helpers/tickets";

beforeEach(resetDb);
afterEach(() => vi.unstubAllGlobals());

const org = "org_a", me = { userId: "u1" };
type Job = Awaited<ReturnType<typeof ticketFrom>>;
const bug = json(triaged({ type: "bug" }));
const checked = () => json({ claims: [] });
const linear = (o: { found?: ReturnType<typeof node>[]; issue?: ReturnType<typeof node> | null } = {}) => fakeLinear((c) =>
  c.query.includes("searchIssues") ? { searchIssues: { nodes: o.found ?? [] } }
    : c.query.includes("issueCreate") ? { issueCreate: { issue: node({ id: "new", key: "ENG-9" }) } }
    : c.query.includes("attachmentCreate") ? { attachmentCreate: { success: true } }
    : { issues: { nodes: o.issue === null ? [] : [o.issue ?? node()] } });
const proposals = (job: Job) => withTenant(org, (tx) => openProposals(tx, org, job.ticketId));
const approve = async (job: Job) => {
  const [p] = await proposals(job);
  await withTenant(org, (tx) => decide(tx, org, p.id, me, "approve", p.paramsHash));
  await runAction({ orgId: org, proposalId: p.id }, false);
};
const params = { title: "Export fails for dana@x.com", steps: "1. Dana Reyes opens Reports\n2. Export", expected: "A file", actual: "An error", environment: "" };
const create = (p = params) => calls(["propose_action", { action: "create_issue", params: p, reason: "Clear defect" }]);

test("a similar open issue leads to link_issue, and approval links the ticket", async () => {
  await connect();
  linear({ found: [node(), node({ id: "closed", state: "completed" })] });
  const job = await ticketFrom("Export fails", { subject: "Export fails" });
  const client = new FakeModelClient([bug, json({ reason: "Same error", issue: "1" }), text("Sorry about this."), checked()]);
  await runAgent(job, client);
  expect(client.steps).toEqual(["triage", "match", "investigate", "check"]);
  expect(client.asked[2].request.tools!.map((t) => t.name)).not.toContain("propose_action");
  expect(await proposals(job)).toEqual([expect.objectContaining({ title: "Link this ticket to ENG-1: Export fails", reason: "Same error", candidates: [] })]);
  await approve(job);
  expect(await proposals(job)).toEqual([]);
  expect(await withTenant(org, (tx) => tx.select().from(issues))).toEqual([expect.objectContaining({ externalId: "issue_1", key: "ENG-1", state: "open" })]);
});

test("matching can only return an issue from the list", async () => {
  const job = await ticketFrom("x"), ticket = (await withTenant(org, (tx) => loadTicket(tx, org, job.ticketId)))!;
  const candidates = [{ externalId: "a", key: "ENG-1", url: "https://linear.app/1", title: "t", state: "open" as const }];
  const answer = (issue: string) => matchIssue(new FakeModelClient([json({ reason: "r", issue })]), ticket, candidates);
  expect((await answer("1")).externalId).toBe("a");
  expect((await answer("none")).externalId).toBeNull();
  await expect(answer("ENG-7")).rejects.toThrow(ModelOutputError);
});

test("a new defect is proposed without contact details, and created once with a link back", async () => {
  await connect();
  const sent = linear();
  const job = await ticketFrom("Export fails");
  await runAgent(job, new FakeModelClient([bug, create(), text("Thanks, we will look."), checked()]));
  const [p] = await proposals(job);
  expect(p.title).toBe("Create the issue: Export fails for [email]");
  expect(JSON.stringify(p)).not.toMatch(/dana|reyes/i);
  await approve(job);
  const input = sent.find((c) => c.query.includes("issueCreate"))!.variables.input as { id: string; description: string };
  expect(input.description).toContain("[Support ticket #1](http://localhost:3100/tickets/1)");
  expect(input.description).not.toMatch(/dana|reyes/i);
  const [row] = await withTenant(org, (tx) => tx.select().from(actionProposals));
  expect(input.id).toBe(row.idempotencyKey);
  expect(await withTenant(org, (tx) => tx.select().from(issueLinks))).toHaveLength(1);
});

test("missing details lead to a question for the customer first", async () => {
  await connect();
  linear();
  const job = await ticketFrom("Export broken");
  const client = new FakeModelClient([json(triaged({ type: "bug", missingFields: ["error message"] })), create(), text("Which error do you see?"), checked()]);
  await runAgent(job, client);
  expect(JSON.stringify(client.asked[2].request.contents.at(-1))).toContain("Ask the customer first for: error message.");
  expect(await proposals(job)).toEqual([]);
  const blank = await ticketFrom("Export broken");
  await runAgent(blank, new FakeModelClient([bug, create({ ...params, steps: " " }), text("What did you do?"), checked()]));
  expect(await proposals(blank)).toEqual([]);
});

test("a teammate can choose another issue from the list", async () => {
  await connect();
  linear({ found: [node(), node({ id: "issue_2", key: "ENG-2" })], issue: node({ id: "issue_2", key: "ENG-2" }) });
  const job = await ticketFrom("Export fails");
  await runAgent(job, new FakeModelClient([bug, json({ reason: "r", issue: "1" }), text("Sorry."), checked()]));
  const [p] = await proposals(job);
  expect(p.candidates.map((c) => c.key)).toEqual(["ENG-2"]);
  await expect(withTenant(org, (tx) => linkInstead(tx, org, p.id, me, "not-listed"))).rejects.toThrow("not found");
  await withTenant(org, (tx) => linkInstead(tx, org, p.id, me, "issue_2"));
  await expect(withTenant(org, (tx) => linkInstead(tx, org, p.id, me, "issue_2"))).rejects.toThrow(ConflictError);
  const [queued] = await queuedJobs("run-action");
  await runAction(queued.data, false);
  expect((await withTenant(org, (tx) => tx.select().from(issues))).map((i) => i.key)).toEqual(["ENG-2"]);
});

test("a second ticket finds the known issue in our own records, and one count is updated", async () => {
  await connect();
  const sent = linear({ issue: node({ id: "new", key: "ENG-9" }) });
  for (const subject of ["Export fails", "Export fails with an error"]) {
    const job = await ticketFrom("Export fails", { subject, email: `${subject.length}@x.com` });
    const known = subject !== "Export fails";
    await runAgent(job, new FakeModelClient([bug, ...(known ? [json({ reason: "r", issue: "1" })] : [create()]), text("Hi."), checked()]));
    await approve(job);
  }
  expect(await withTenant(org, (tx) => tx.select().from(issueLinks))).toHaveLength(2);
  expect(await withTenant(org, (tx) => tx.select().from(issues))).toHaveLength(1);
  for (const { data } of await queuedJobs("issue-count")) await showIssueCount(data);
  const counts = sent.filter((c) => c.query.includes("attachmentCreate")).map((c) => c.variables.input as { title: string; url: string });
  expect(new Set(counts.map((c) => c.url)).size).toBe(1);
  expect(counts.at(-1)!.title).toBe("2 support tickets");
});

test("without Linear, or while it is down, a bug still gets a normal draft", async () => {
  const draftOf = async (job: Job) => (await withTenant(org, (tx) => tx.select().from(drafts).where(eq(drafts.ticketId, job.ticketId)))).map((d) => d.body);
  const first = await ticketFrom("Export fails");
  await runAgent(first, new FakeModelClient([bug, text("Hi."), checked()]));
  expect(await draftOf(first)).toEqual(["Hi."]);
  await connect();
  fakeLinear(() => new Response("", { status: 503 }));
  const second = await ticketFrom("Export fails");
  await runAgent(second, new FakeModelClient([bug, text("Hello."), checked()]));
  expect(await draftOf(second)).toEqual(["Hello."]);
});
