import { eq } from "drizzle-orm";
import { ModelOutputError, ModelUnavailableError } from "../../src/agent/client";
import { runAgent } from "../../src/agent/pipeline";
import { replyToTicket, updateTicket } from "../../src/core/tickets";
import { accounts, drafts, handoffBriefs, tickets, triageResults } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { queuedJobs, resetDb } from "../helpers/db";
import { brief, calls, FakeModelClient, json, text, triaged } from "../helpers/model";
import { addArticle, customerSays, ticketFrom } from "../helpers/tickets";

beforeEach(resetDb);

type Job = { orgId: string; ticketId: string; messageId: string };
const state = (job: Job) => withTenant(job.orgId, async (tx) => ({
  ticket: (await tx.select().from(tickets).where(eq(tickets.id, job.ticketId)))[0],
  triage: await tx.select().from(triageResults), drafts: await tx.select().from(drafts), briefs: await tx.select().from(handoffBriefs),
}));
const claims = (...supported: boolean[]) => json({ claims: supported.map((s, i) => ({ text: `claim ${i}`, supported: s, reason: "r" })) });

test("an ordinary question gets a checked draft", async () => {
  await addArticle("# Limits\nExports stop at 50,000 rows.");
  const job = await ticketFrom("Why does my export stop?");
  expect(await queuedJobs("run-agent")).toEqual([expect.objectContaining({ data: job })]);
  const client = new FakeModelClient([
    json(triaged({ priority: "low" })), calls(["search_knowledge", { query: "export" }], ["find_similar_tickets", { query: "export" }]),
    text("Exports stop at 50,000 rows.", "PRIVATE REASONING"),
    claims(true)]);
  await runAgent(job, client);
  expect(client.steps).toEqual(["triage", "investigate", "investigate", "check"]);
  expect(await state(job)).toMatchObject({
    ticket: { type: "how_to", priority: "low", aiState: null, status: "new" }, briefs: [],
    triage: [{ result: triaged({ priority: "low" }), escalationReasons: [] }],
    drafts: [{ body: "Exports stop at 50,000 rows.", status: "ready", messageId: job.messageId }] });
  // The checker sees the draft and the sources, but not how the drafter got there.
  const seen = JSON.stringify(client.asked.at(-1)!.request);
  expect(seen).toContain("# Limits".slice(2));
  expect(seen).toContain("Exports stop at 50,000 rows.");
  expect(seen).not.toContain("PRIVATE REASONING");
  expect(seen).not.toContain("functionCall");
});

test("one unsupported claim blocks the draft and says which", async () => {
  const job = await ticketFrom("Can I get more rows?");
  await runAgent(job, new FakeModelClient([json(triaged()), text("Yes, tomorrow."), claims(true, false)]));
  expect((await state(job)).drafts).toEqual([expect.objectContaining({ status: "blocked",
    checks: { pass: false, claims: [{ text: "claim 0", supported: true, reason: "r" }, { text: "claim 1", supported: false, reason: "r" }] } })]);
});

test("running the same job twice saves one draft and asks the model nothing more", async () => {
  const job = await ticketFrom("Question");
  await runAgent(job, new FakeModelClient([json(triaged()), text("Which one?"), claims()]));
  const again = new FakeModelClient([]);
  await runAgent(job, again);
  expect(again.asked).toEqual([]);
  expect((await state(job)).drafts).toHaveLength(1);
});

test("a newer customer message stops the work and supersedes an earlier draft", async () => {
  const job = await ticketFrom("Question");
  const client = new FakeModelClient([json(triaged()), async () => { await customerSays(job, "Never mind, other question"); return text("Old answer"); }]);
  await runAgent(job, client);
  expect(client.steps).toEqual(["triage", "investigate"]);
  expect((await state(job)).drafts).toEqual([]);

  const next = { ...job, messageId: (await queuedJobs("run-agent")).map((j) => j.data.messageId).find((id) => id !== job.messageId)! };
  await runAgent(next, new FakeModelClient([json(triaged()), text("Answer"), claims()]));
  await customerSays(job, "out of office", true);
  expect((await state(job)).drafts[0].status).toBe("ready");
  await customerSays(job, "One more thing");
  expect((await state(job)).drafts).toEqual([expect.objectContaining({ body: "Answer", status: "superseded" })]);
});

test("a message arriving during the last model call still discards the draft", async () => {
  const job = await ticketFrom("Question");
  await runAgent(job, new FakeModelClient([json(triaged()), text("Old"), async () => { await customerSays(job, "wait"); return claims(); }]));
  expect((await state(job)).drafts).toEqual([]);
});

test("a teammate's reply makes the agent stand down", async () => {
  const job = await ticketFrom("Question");
  await withTenant("org_a", (tx) => replyToTicket(tx, "org_a", {
    ticketId: job.ticketId, userId: "u1", bodyText: "Done", lastSeenMessageId: job.messageId, now: new Date() }));
  const client = new FakeModelClient([]);
  await runAgent(job, client);
  expect(client.asked).toEqual([]);
});

test("escalated tickets get a brief, at least high priority, and no draft", async () => {
  const job = await ticketFrom("I tried a restart. I want to talk to a person.");
  const client = new FakeModelClient([json(triaged()), json(brief({
    tried: [{ step: "Restarted", quote: "I tried a  restart." }, { step: "Reinstalled", quote: "reinstalled the app" }],
    evidence: [{ quote: "I want to talk to a person", sourceId: "conversation" }, { quote: "invented", sourceId: "conversation" }, { quote: "I tried", sourceId: "nowhere" }],
  }))]);
  await runAgent(job, client);
  expect(client.steps).toEqual(["triage", "handoff"]);
  expect(await state(job)).toMatchObject({
    ticket: { priority: "high" }, drafts: [], triage: [{ escalationReasons: ["human_requested"] }],
    // Only steps and quotes found in the conversation survive.
    briefs: [{ content: { tried: ["Restarted"], evidence: [{ text: "I want to talk to a person", source: "Conversation" }] } }] });
});

test("the customer's VIP account escalates", async () => {
  await withTenant("org_a", (tx) => tx.insert(accounts).values({ orgId: "org_a", name: "X", domain: "x.com", tier: "vip" }));
  const job = await ticketFrom("Question");
  await runAgent(job, new FakeModelClient([json(triaged()), json(brief())]));
  expect((await state(job)).triage[0].escalationReasons).toEqual(["vip"]);
});

test("an unknown ticket type, or a failed check, goes to a person", async () => {
  const job = await ticketFrom("Question");
  await runAgent(job, new FakeModelClient([json({ ...triaged(), type: "made_up" }), json(brief())]));
  expect(await state(job)).toMatchObject({
    ticket: { type: null, priority: "high" }, drafts: [], triage: [{ result: null, escalationReasons: ["low_confidence"] }], briefs: [{}] });

  const second = await ticketFrom("Question");
  await runAgent(second, new FakeModelClient([json(triaged()), text("Answer"), new ModelOutputError("refusal"), new ModelOutputError("refusal")]));
  expect((await state(second)).drafts).toEqual([]);
});

test("when unavailable, rules still apply, the ticket is labelled, and a retry finishes the work", async () => {
  const job = await ticketFrom("We were hacked");
  const down = () => new FakeModelClient([new ModelUnavailableError("overloaded_error")]);
  await expect(runAgent(job, down())).rejects.toThrow(ModelUnavailableError);
  await expect(runAgent(job, down())).rejects.toThrow(ModelUnavailableError);
  expect(await state(job)).toMatchObject({
    ticket: { status: "new", priority: "high", aiState: "unavailable" }, triage: [{ result: null, escalationReasons: ["security"] }] });
  await runAgent(job, new FakeModelClient([json(triaged({ type: "security" })), json(brief())]));
  expect(await state(job)).toMatchObject({ ticket: { type: "security", aiState: null }, triage: [{ result: { type: "security" } }], briefs: [{}] });
});

test("automated mail never starts the agent", async () => {
  const job = await ticketFrom("I am away", { automated: true });
  expect(await queuedJobs("run-agent")).toEqual([]);
  const client = new FakeModelClient([]);
  await runAgent(job, client);
  expect(client.asked).toEqual([]);
});

test("a teammate's priority or type is never overwritten, and a later message only raises priority", async () => {
  const job = await ticketFrom("Question");
  await runAgent(job, new FakeModelClient([json(triaged({ priority: "high" })), text("A"), claims()]));
  const second = { ...job, messageId: await customerSays(job, "thanks") };
  await runAgent(second, new FakeModelClient([json(triaged({ priority: "low", type: "other" })), text("B"), claims()]));
  expect((await state(job)).ticket).toMatchObject({ priority: "high", type: "other" });

  await withTenant("org_a", async (tx) => {
    await updateTicket(tx, "org_a", job.ticketId, { priority: "low", type: "billing" }, { type: "user", id: "u1" }, new Date());
  });
  // The correction is kept beside the agent's own answer.
  expect((await state(job)).triage.find((t) => t.messageId === second.messageId))
    .toMatchObject({ result: { type: "other" }, correctedType: "billing", correctedBy: "u1" });
  const third = { ...job, messageId: await customerSays(job, "we were hacked") };
  await runAgent(third, new FakeModelClient([json(triaged({ priority: "urgent", type: "security" })), json(brief())]));
  expect((await state(job)).ticket).toMatchObject({ priority: "low", type: "billing" });
});
