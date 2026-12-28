import { and, desc, eq } from "drizzle-orm";
import { answerQuestion } from "../../../src/core/confirm";
import { runAgent } from "../../../src/agent/pipeline";
import { setMode } from "../../../src/core/autonomy";
import { ConflictError } from "../../../src/core/errors";
import { sendFixUpdates } from "../../../src/core/fix-updates";
import { exportCsv, getMetrics } from "../../../src/core/metrics";
import { getTicket } from "../../../src/core/queries";
import { addNote, replyToTicket, retryDelivery, updateTicket } from "../../../src/core/tickets";
import { drafts, issueLinks, issues, messages, resolutions, tickets } from "../../../src/db/schema";
import { withTenant } from "../../../src/db/tenant";
import { checkThanks } from "../../../src/worker/check-thanks";
import { syncTicket } from "../../../src/worker/sync-ticket";
import { writeBack } from "../../../src/worker/write-back";
import { queuedJobs, resetDb } from "../../helpers/db";
import { AGENT } from "../../helpers/fake-zendesk";
import { calls, FakeModelClient, json, text, triaged } from "../../helpers/model";
import { addArticle, ticketFrom } from "../../helpers/tickets";
import { connectZendesk, fakeZendesk, runZendeskJobs } from "../../helpers/zendesk";

beforeEach(async () => { await resetDb(); });
afterEach(() => vi.unstubAllGlobals());

const org = "org_a", me = "user_1";
const inOrg = <T>(fn: Parameters<typeof withTenant<T>>[1]) => withTenant(org, fn);
const mode = (m: "shadow" | "approve") => inOrg((tx) => setMode(tx, org, me, "how_to", m));
const ours = async (id: number) => (await inOrg((tx) => tx.select().from(tickets).where(eq(tickets.externalId, String(id)))))[0];
const newest = async (ticketId: string, kind: "reply" | "inbound") => (await inOrg((tx) => tx.select().from(messages)
  .where(and(eq(messages.ticketId, ticketId), eq(messages.kind, kind))).orderBy(desc(messages.seq)).limit(1)))[0];

/** A Zendesk ticket that is copied here and has a checked draft. */
async function drafted(m: "shadow" | "approve" = "approve", o: { askWhenSolved?: boolean } = {}) {
  const z = fakeZendesk(), id = z.add();
  await connectZendesk(o);
  await mode(m);
  await addArticle("# Limits\nExports stop at 50,000 rows.");
  await syncTicket({ orgId: org, externalId: String(id) });
  const [job] = await queuedJobs("run-agent");
  await runAgent(job.data, new FakeModelClient([json(triaged()), calls(["search_knowledge", { query: "export" }]),
    ({ contents }) => text(`Exports stop at 50,000 rows. [[${(contents.at(-1)!.parts![0].functionResponse!.response!.result as { passages: { id: string }[] }[])[0].passages[0].id}]]`),
    json({ claims: [{ text: "c", supported: true, reason: "r" }] })]));
  const ticket = await ours(id), [draft] = await inOrg((tx) => tx.select().from(drafts));
  const reply = (bodyText = draft.body) => inOrg((tx) => replyToTicket(tx, org, { ticketId: ticket.id, userId: me, bodyText, lastSeenMessageId: job.data.messageId, draftId: draft.id, now: new Date() }));
  const solve = () => inOrg((tx) => updateTicket(tx, org, ticket.id, { status: "solved" }, { type: "user", id: me }, new Date()));
  return { z, id, ticketId: ticket.id, draft, reply, solve };
}
const token = (z: ReturnType<typeof fakeZendesk>, id: number) => /\/resolved\/(\w+)/.exec(z.bodies(id, true).at(-1)!)![1];

test("in shadow mode, nothing is written to Zendesk, not even when a ticket is solved there", async () => {
  const { z, id } = await drafted("shadow");
  z.comment(id, "Try this", { by: AGENT });
  z.set(id, { status: "solved" });
  await syncTicket({ orgId: org, externalId: String(id) });
  await runZendeskJobs();
  expect(z.requests.filter((r) => r.method !== "GET")).toEqual([]);
  expect(await inOrg((tx) => tx.select().from(resolutions))).toMatchObject([{ state: "awaiting", requestMessageId: null }]);
});

test("in approve mode, one private note holds the draft, sources and a link to approve", async () => {
  const { z, id, draft, ticketId } = await drafted();
  await runZendeskJobs();
  await syncTicket({ orgId: org, externalId: String(id) });
  expect(z.bodies(id, true)).toHaveLength(1);
  const [note, ...more] = z.bodies(id, false);
  expect(more).toEqual([]);
  expect(note).toContain(draft.body);
  expect(note).toContain("Sources:\n- Limits");
  expect(note).toMatch(/\/tickets\/1$/);
  // Our own comment does not start the agent again, withdraw the draft, or show up as a second note here.
  expect(await queuedJobs("run-agent")).toHaveLength(1);
  const seen = (await inOrg((tx) => getTicket(tx, org, 1)))!;
  expect(seen).toMatchObject({ draft: { id: draft.id }, messages: [{ kind: "inbound" }] });
  expect(await inOrg((tx) => tx.$count(messages, eq(messages.ticketId, ticketId)))).toBe(2);
});

test("an approved reply is public, exactly as approved, appears once, and leaves the ticket pending", async () => {
  const { z, id, reply, ticketId } = await drafted();
  const messageId = await reply("Exactly this.\n\n- one\n- two");
  await runZendeskJobs();
  for (let i = 0; i < 2; i++) await writeBack({ orgId: org, ticketId, messageId });
  await syncTicket({ orgId: org, externalId: String(id) });
  expect(z.bodies(id, true)).toEqual(["Why does my export stop?", "Exactly this.\n\n- one\n- two"]);
  expect(z.tickets.get(id)!.status).toBe("pending");
  expect(await ours(id)).toMatchObject({ status: "pending", statusFrom: null });
  expect(await newest(ticketId, "reply")).toMatchObject({ id: messageId, delivery: "sent", externalId: expect.any(String), externalAuthor: null });
  expect(await queuedJobs("send-reply")).toEqual([]);
});

test("teammates' notes appear in Zendesk as private ones", async () => {
  const { z, id, ticketId } = await drafted("shadow");
  await inOrg((tx) => addNote(tx, org, { ticketId, userId: me, bodyText: "Ask Kim", now: new Date() }));
  await runZendeskJobs();
  expect(z.bodies(id, false)).toEqual(["Ask Kim"]);
});

test("a new Zendesk comment since the draft stops the reply and withdraws the draft", async () => {
  const { z, id, reply, ticketId } = await drafted();
  await runZendeskJobs();
  await reply();
  // An agent answers there first, and its webhook has not arrived yet.
  z.comment(id, "I answered already", { by: AGENT });
  await runZendeskJobs();
  expect(z.bodies(id, true)).toEqual(["Why does my export stop?", "I answered already"]);
  expect((await inOrg((tx) => tx.select().from(drafts)))[0].status).toBe("superseded");
  expect((await inOrg((tx) => tx.select().from(messages).where(and(eq(messages.ticketId, ticketId), eq(messages.kind, "reply"))).orderBy(messages.seq)))
    .map((m) => [m.delivery, m.externalAuthor])).toEqual([["failed", null], ["sent", "Sam Agent"]]);
  expect((await ours(id)).status).toBe(z.tickets.get(id)!.status);
});

test("a comment between our reading and writing is caught by Zendesk's protected update", async () => {
  const { z, id, reply } = await drafted("shadow");
  await reply();
  let once = true;
  z.control.after = (method, path) => { if (once && method === "GET" && path.includes("/comments")) { once = false; z.comment(id, "One more thing"); } };
  await runZendeskJobs();
  expect(z.bodies(id, true)).toEqual(["Why does my export stop?", "One more thing"]);
  // The customer's new message is handled as usual.
  expect(await queuedJobs("run-agent")).toHaveLength(2);
  expect((await ours(id)).status).toBe("new");
});

test("after a timeout, our marker is looked for before trying again", async () => {
  const { z, id, reply, ticketId } = await drafted("shadow");
  const job = { orgId: org, ticketId, messageId: await reply("Once") };
  z.control.after = (method) => { if (method === "PUT") { z.control.after = undefined; throw new Error("connection lost after Zendesk accepted it"); } };
  await expect(writeBack(job)).rejects.toThrow();
  await writeBack(job);
  expect(z.bodies(id, true).filter((b) => b === "Once")).toHaveLength(1);
  expect(await newest(ticketId, "reply")).toMatchObject({ delivery: "sent" });
});

test("a sync that sees our comment first recognises it", async () => {
  const { z, id, reply, ticketId } = await drafted("shadow");
  const job = { orgId: org, ticketId, messageId: await reply("Once") };
  z.control.after = (method) => { if (method === "PUT") { z.control.after = undefined; throw new Error("lost"); } };
  await expect(writeBack(job)).rejects.toThrow();
  await syncTicket({ orgId: org, externalId: String(id) });
  expect(await newest(ticketId, "reply")).toMatchObject({ id: job.messageId, delivery: "sent" });
  expect(await inOrg((tx) => tx.$count(messages, and(eq(messages.ticketId, ticketId), eq(messages.kind, "reply"))))).toBe(1);
});

test("if it is still unclear, the state is unknown, and trying again never sends it twice", async () => {
  const { z, id, reply, ticketId } = await drafted("shadow");
  const messageId = await reply("Once"), job = { orgId: org, ticketId, messageId };
  z.control.after = (method) => { if (method === "PUT") throw new Error("lost"); };
  await expect(writeBack(job)).rejects.toThrow();
  z.control.before = () => new Response("", { status: 503 });
  await writeBack(job, true);
  expect((await newest(ticketId, "reply")).delivery).toBe("unknown");
  z.control.before = z.control.after = undefined;
  await inOrg((tx) => retryDelivery(tx, org, messageId, me));
  await runZendeskJobs();
  expect(z.bodies(id, true).filter((b) => b === "Once")).toHaveLength(1);
  expect((await newest(ticketId, "reply")).delivery).toBe("sent");
});

test("a closed Zendesk ticket shows that it is closed, instead of failing again and again", async () => {
  const { z, id, reply, ticketId } = await drafted("shadow");
  await reply();
  z.set(id, { status: "closed" });
  await runZendeskJobs();
  expect(await newest(ticketId, "reply")).toMatchObject({ delivery: "failed" });
  expect(await inOrg((tx) => getTicket(tx, org, 1))).toMatchObject({ externalClosed: true, status: "solved" });
  await expect(inOrg(async (tx) => replyToTicket(tx, org, { ticketId, userId: me, bodyText: "x", lastSeenMessageId: (await newest(ticketId, "reply")).id, now: new Date() }))).rejects.toThrow(ConflictError);
});

test("a status changed there first is not overwritten", async () => {
  const { z, id, solve } = await drafted("shadow");
  await solve();
  z.set(id, { status: "hold" });
  await runZendeskJobs();
  expect(z.tickets.get(id)!.status).toBe("hold");
  expect((await ours(id)).status).toBe("pending");
});

test("solving in Zendesk starts resolution tracking; the question is asked once, and a yes appears as a private note", async () => {
  const { z, id } = await drafted();
  z.comment(id, "Try this", { by: AGENT });
  z.set(id, { status: "solved" });
  for (let i = 0; i < 2; i++) { await syncTicket({ orgId: org, externalId: String(id) }); await runZendeskJobs(); }
  expect(z.bodies(id, true).filter((b) => b.includes("/resolved/"))).toHaveLength(1);
  expect(z.tickets.get(id)!.status).toBe("solved");
  for (let i = 0; i < 2; i++) expect(await answerQuestion(token(z, id), true, new Date())).toBe(true);
  await runZendeskJobs();
  expect(z.bodies(id, false).filter((b) => b.includes("yes"))).toHaveLength(1);
  expect(await inOrg((tx) => tx.select().from(resolutions))).toMatchObject([{ state: "confirmed", evidence: "customer_link" }]);
});

test("solving here carries over, and \"No\" reopens the Zendesk ticket", async () => {
  const { z, id, reply, solve } = await drafted();
  await reply();
  await solve();
  await runZendeskJobs();
  expect(z.tickets.get(id)!.status).toBe("solved");
  expect(await answerQuestion(token(z, id), false, new Date())).toBe(true);
  await runZendeskJobs();
  expect(z.tickets.get(id)!.status).toBe("open");
  expect(await ours(id)).toMatchObject({ status: "open", statusFrom: null });
  expect((await inOrg((tx) => tx.select().from(resolutions)))).toMatchObject([{ state: "reopened" }]);
});

test("if the ticket is closed by then, \"No\" opens one follow-up", async () => {
  const { z, id, reply, solve } = await drafted();
  await reply();
  await solve();
  await runZendeskJobs();
  const link = token(z, id);
  z.set(id, { status: "closed" });
  await answerQuestion(link, false, new Date());
  await runZendeskJobs();
  expect(z.tickets.get(id)!.followup_ids).toHaveLength(1);
  const [followUp] = z.tickets.get(id)!.followup_ids;
  await syncTicket({ orgId: org, externalId: String(followUp) });
  expect(await ours(followUp)).toMatchObject({ source: "zendesk", status: "new" });
  expect((await ours(id)).status).toBe("solved");
  // The follow-up is for a person: the customer wrote nothing new for the agent to answer.
  expect(await queuedJobs("run-agent")).toHaveLength(1);
  expect(await inOrg((tx) => tx.select().from(resolutions))).toMatchObject([{ state: "reopened" }]);
});

test("a thank-you that reopens the Zendesk ticket solves it again, and counts as confirmed", async () => {
  const { z, id, reply, solve } = await drafted();
  await reply();
  await solve();
  await runZendeskJobs();
  z.comment(id, "Thanks, that works!");
  await syncTicket({ orgId: org, externalId: String(id) });
  const [job] = await queuedJobs("check-thanks");
  await checkThanks(job.data, new FakeModelClient([json({ onlyThanks: true })]));
  await runZendeskJobs();
  expect(z.tickets.get(id)!.status).toBe("solved");
  expect(await inOrg((tx) => tx.select().from(resolutions))).toMatchObject([{ state: "confirmed", evidence: "customer_message" }]);
});

test("a team with its own survey can switch our question off", async () => {
  const { z, id, reply, solve } = await drafted("approve", { askWhenSolved: false });
  await reply();
  await solve();
  await runZendeskJobs();
  expect(z.bodies(id, true)).toHaveLength(2);
  expect(await inOrg((tx) => tx.select().from(resolutions))).toMatchObject([{ state: "awaiting" }]);
});

test("fix updates go out as Zendesk public replies", async () => {
  const { z, id, ticketId } = await drafted("shadow");
  const issueId = await inOrg(async (tx) => {
    const { connectionId } = (await tx.select().from(tickets))[0];
    const [issue] = await tx.insert(issues).values({ orgId: org, connectionId: connectionId!, externalId: "i", key: "ENG-1", url: "https://x", title: "t", state: "completed", completedAt: new Date() }).returning();
    await tx.insert(issueLinks).values({ orgId: org, issueId: issue.id, ticketId });
    return issue.id;
  });
  await inOrg((tx) => sendFixUpdates(tx, org, { issueId, releaseNote: "Exports finish now.", ticketIds: [ticketId], userId: me, now: new Date() }));
  await runZendeskJobs();
  expect(z.bodies(id, true).at(-1)).toMatch(/Exports finish now\.[^]*\/resolved\//);
  expect(z.tickets.get(id)!.status).toBe("solved");
});

test("results can be split by native and Zendesk", async () => {
  await drafted("shadow");
  await ticketFrom("native one");
  const range = { from: new Date(Date.now() - 60_000), to: new Date(Date.now() + 60_000) };
  const created = (source?: "native" | "zendesk") => inOrg(async (tx) => (await getMetrics(tx, org, { ...range, source })).counts.created);
  expect([await created(), await created("native"), await created("zendesk")]).toEqual([2, 1, 1]);
  expect((await inOrg((tx) => exportCsv(tx, org, { ...range, source: "zendesk" }))).trim().split("\r\n")).toHaveLength(2);
});

test("with duplicate, late and missing webhooks, a whole conversation ends right, with no loop", async () => {
  const { z, id, reply, solve } = await drafted();
  const event = () => syncTicket({ orgId: org, externalId: String(id) });
  await runZendeskJobs();
  for (let i = 0; i < 3; i++) await event();
  await reply("Answer");
  await event();
  await runZendeskJobs();
  await event();
  await solve();
  await event();
  await runZendeskJobs();
  await event();
  const writes = () => z.requests.filter((r) => r.method !== "GET").length, before = writes();
  for (let i = 0; i < 3; i++) { await event(); await runZendeskJobs(); }
  expect(writes()).toBe(before);
  expect(z.bodies(id, true).map((b) => b.split("\n")[0])).toEqual(["Why does my export stop?", "Answer", expect.any(String)]);
  expect(await ours(id)).toMatchObject({ status: "solved", statusFrom: null });
  expect(await inOrg((tx) => tx.$count(resolutions))).toBe(1);
  expect(await queuedJobs("run-agent")).toHaveLength(1);
});
