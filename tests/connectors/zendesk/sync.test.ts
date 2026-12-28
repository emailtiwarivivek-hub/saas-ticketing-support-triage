import { and, asc, eq } from "drizzle-orm";
import { runAgent } from "../../../src/agent/pipeline";
import { listTickets } from "../../../src/core/queries";
import { messages, tickets, contacts, resolutions, drafts } from "../../../src/db/schema";
import { withTenant } from "../../../src/db/tenant";
import { loadTicket } from "../../../src/agent/context";
import { reconcile } from "../../../src/worker/reconcile";
import { syncTicket } from "../../../src/worker/sync-ticket";
import { queuedJobs, resetDb } from "../../helpers/db";
import { AGENT, CHATTER } from "../../helpers/fake-zendesk";
import { connectZendesk, fakeZendesk, runZendeskJobs } from "../../helpers/zendesk";
import { brief, FakeModelClient, json, triaged } from "../../helpers/model";

beforeEach(async () => { await resetDb(); });
afterEach(() => vi.unstubAllGlobals());

const org = "org_a";
const inOrg = <T>(fn: Parameters<typeof withTenant<T>>[1]) => withTenant(org, fn);
const sync = (id: number) => syncTicket({ orgId: org, externalId: String(id) });
const ours = async (id: number) => (await inOrg((tx) => tx.select().from(tickets).where(eq(tickets.externalId, String(id)))))[0];
const thread = async (id: number) => inOrg(async (tx) => tx.select({ kind: messages.kind, text: messages.bodyText, by: messages.externalAuthor }).from(messages)
  .where(and(eq(messages.orgId, org), eq(messages.ticketId, (await ours(id)).id))).orderBy(asc(messages.seq)));
const DAY = 86_400_000;

test("a webhook only signals a change: the ticket is read fresh, and repeats end in the same state", async () => {
  const z = fakeZendesk(), id = z.add();
  await connectZendesk();
  z.comment(id, "It is the CSV one", { files: ["log.txt"] });
  z.comment(id, "Which browser?", { by: AGENT });
  for (let i = 0; i < 3; i++) await sync(id);
  expect(await thread(id)).toEqual([
    { kind: "inbound", text: "Why does my export stop?", by: null }, { kind: "inbound", text: "It is the CSV one\n[File in Zendesk: log.txt]", by: null }, { kind: "reply", text: "Which browser?", by: "Sam Agent" }]);
  expect(await ours(id)).toMatchObject({ source: "zendesk", status: "open", subject: "Export stops", firstRespondedAt: expect.any(Date) });
  // The last word is an agent's, so there is nothing to answer.
  expect(await queuedJobs("run-agent")).toEqual([]);
});

test("an older answer that arrives late does not replace a newer one, and parallel events create one ticket", async () => {
  const z = fakeZendesk(), id = z.add();
  await connectZendesk();
  await Promise.all([sync(id), sync(id), sync(id)]);
  expect(await inOrg((tx) => tx.$count(tickets))).toBe(1);
  const old = structuredClone(z.tickets.get(id)!);
  z.set(id, { status: "pending", subject: "New subject" });
  await sync(id);
  z.tickets.set(id, old);
  await sync(id);
  expect(await ours(id)).toMatchObject({ status: "pending", subject: "New subject" });
});

test("each Zendesk status has ours", async () => {
  const z = fakeZendesk();
  await connectZendesk();
  for (const [theirs, status] of [["new", "new"], ["open", "open"], ["pending", "pending"], ["hold", "pending"], ["solved", "solved"], ["closed", "solved"]] as const) {
    const id = z.add({ status: theirs });
    await sync(id);
    expect((await ours(id)).status).toBe(status);
  }
});

test("private comments become notes, and never reach the agent", async () => {
  const z = fakeZendesk(), id = z.add();
  await connectZendesk();
  z.comment(id, "SECRET: do not refund", { by: AGENT, public: false });
  await sync(id);
  expect((await thread(id))[1]).toMatchObject({ kind: "note", by: "Sam Agent" });
  const { id: ticketId } = await ours(id);
  expect(JSON.stringify(await inOrg((tx) => loadTicket(tx, org, ticketId)))).not.toContain("SECRET");
  // A note does not stop the agent from answering the customer.
  const [job] = await queuedJobs("run-agent");
  const model = new FakeModelClient([json(triaged({ escalation: ["legal"] })), json(brief())]);
  await runAgent(job.data, model);
  expect(JSON.stringify(model.asked)).not.toContain("SECRET");
});

test("merged and deleted tickets are closed here, without asking anyone, and their drafts are withdrawn", async () => {
  const z = fakeZendesk(), merged = z.add(), deleted = z.add();
  await connectZendesk();
  for (const id of [merged, deleted]) {
    await sync(id);
    const { id: ticketId } = await ours(id);
    const [m] = await inOrg((tx) => tx.select().from(messages).where(eq(messages.ticketId, ticketId)));
    await inOrg((tx) => tx.insert(drafts).values({ orgId: org, ticketId, messageId: m.id, body: "b", citations: [], checks: {}, status: "ready" }));
  }
  z.set(merged, { status: "closed", tags: ["closed_by_merge"] });
  z.tickets.delete(deleted);
  for (const id of [merged, deleted]) { await sync(id); expect(await ours(id)).toMatchObject({ status: "solved", externalClosed: true }); }
  expect((await inOrg((tx) => tx.select().from(drafts))).map((d) => d.status)).toEqual(["superseded", "superseded"]);
  expect(await inOrg((tx) => tx.$count(resolutions))).toBe(0);
});

test("connecting copies 90 days of history without running the agent, and later finds changes whose webhook never came", async () => {
  const z = fakeZendesk(), old = z.add({ at: new Date(Date.now() - 100 * DAY) });
  const past = [30, 20, 10, 5, 2].map((d) => z.add({ at: new Date(Date.now() - d * DAY), status: d === 10 ? "closed" : "open" }));
  await connectZendesk();
  await reconcile({ orgId: org });
  expect(await queuedJobs("sync-history")).toHaveLength(5);
  await runZendeskJobs();
  expect(await ours(old)).toBeUndefined();
  expect((await Promise.all(past.map(ours))).map((t) => t.status)).toEqual(["open", "open", "solved", "open", "open"]);
  expect(await queuedJobs("run-agent")).toEqual([]);
  expect(await inOrg((tx) => tx.$count(resolutions))).toBe(0);
  // From now on, a customer's new comment on an old ticket is live.
  z.comment(past[0], "Still broken");
  const fresh = z.add();
  // As the schedule runs it.
  await reconcile(null);
  await runZendeskJobs();
  expect(await queuedJobs("run-agent")).toHaveLength(2);
  expect(await ours(fresh)).toBeDefined();
  // Nothing changed, so nothing is read again.
  await reconcile({});
  expect([...await queuedJobs("sync-ticket"), ...await queuedJobs("sync-history")]).toEqual([]);
});

test("our timers and email do not run for Zendesk tickets, and no due time is shown", async () => {
  const z = fakeZendesk(), id = z.add();
  await connectZendesk();
  await sync(id);
  z.set(id, { status: "pending" });
  await sync(id);
  z.comment(id, "More");
  await sync(id);
  for (const name of ["sla-check", "send-reply"] as const) expect(await queuedJobs(name)).toEqual([]);
  const { items } = await inOrg((tx) => listTickets(tx, org, { view: "all", userId: "u" }));
  expect(items).toMatchObject([{ source: "zendesk", dueAt: null }]);
});

test("a requester without an email address still syncs", async () => {
  const z = fakeZendesk(), id = z.add({ by: CHATTER });
  await connectZendesk();
  await sync(id);
  expect(await inOrg((tx) => tx.select({ name: contacts.name }).from(contacts))).toEqual([{ name: "Chat visitor" }]);
  expect((await inOrg((tx) => listTickets(tx, org, { view: "all", userId: "u" }))).items[0].contactEmail).toBe("no email address");
});
