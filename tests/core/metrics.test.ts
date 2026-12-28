import { setModeAction } from "../../src/app/(app)/settings/autonomy/actions";
import { GET } from "../../src/app/api/results/route";
import { runAgent } from "../../src/agent/pipeline";
import { getMode, setMode } from "../../src/core/autonomy";
import { compareDrafts, exportCsv, getMetrics, listMetricTickets, METRICS, type Metric } from "../../src/core/metrics";
import { getTicket } from "../../src/core/queries";
import { recordResolution, type ResolutionEvent } from "../../src/core/resolution";
import { replyToTicket, updateTicket } from "../../src/core/tickets";
import { drafts } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { createOrg, joinOrg, signedInUser } from "../helpers/auth";
import { resetDb } from "../helpers/db";
import { FakeModelClient, json, text, triaged } from "../helpers/model";
import { ticketFrom } from "../helpers/tickets";

const request = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => request.headers }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${to}`); }, notFound: () => { throw new Error("not found"); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
beforeEach(async () => { await resetDb(); request.headers = new Headers(); });

const org = "org_a";
const range = () => ({ from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 86_400_000) });
const metrics = (r = range()) => withTenant(org, (tx) => getMetrics(tx, org, r));
async function solved(...events: ResolutionEvent[]) {
  const { ticketId, messageId } = await ticketFrom("=SECRET()", { subject: "=SECRET()" });
  await withTenant(org, async (tx) => {
    await replyToTicket(tx, org, { ticketId, userId: "u1", bodyText: "a", lastSeenMessageId: messageId, now: new Date(Date.now() + 600_000) });
    await updateTicket(tx, org, ticketId, { status: "solved" }, { type: "user", id: "u1" }, new Date());
    for (const e of events) await recordResolution(tx, org, ticketId, e, new Date());
  });
  return ticketId;
}

test("the four outcomes are separate and add up; the headline is confirmed out of settled", async () => {
  await solved("customer_yes");
  await solved("timeout");
  await solved("timeout", "customer_yes");
  await solved("customer_no");
  await solved();
  await ticketFrom("open one");
  const m = await metrics();
  expect(m.counts).toMatchObject({ created: 6, answered: 5, solved: 5, confirmed: 2, unconfirmed: 1, reopened: 1, awaiting: 1 });
  expect(m).toMatchObject({ settled: 4, confirmedRate: 0.5, reopenRate: 0.25 });
  expect(m.medianFirstResponseMinutes).toBeCloseTo(10, 0);
});

test("a ticket solved twice counts once, by its newest solution", async () => {
  const ticketId = await solved("customer_no");
  await withTenant(org, async (tx) => {
    await updateTicket(tx, org, ticketId, { status: "open" }, { type: "user", id: "u1" }, new Date());
    await updateTicket(tx, org, ticketId, { status: "solved" }, { type: "user", id: "u1" }, new Date());
  });
  expect((await metrics()).counts).toMatchObject({ solved: 1, reopened: 0, awaiting: 1 });
});

test("every number has a list of exactly that many tickets", async () => {
  await solved("customer_yes");
  await solved();
  const m = await metrics();
  for (const metric of Object.keys(METRICS) as Metric[])
    expect([metric, await withTenant(org, async (tx) => (await listMetricTickets(tx, org, range(), metric)).length)]).toEqual([metric, m.counts[metric]]);
});

test("no data means no rate, not 0%, and other periods and organisations stay out", async () => {
  await withTenant("org_b", async () => {});
  expect(await metrics()).toMatchObject({ confirmedRate: null, reopenRate: null, medianFirstResponseMinutes: null, settled: 0, aiCostUsd: 0 });
  await solved("customer_yes");
  expect((await withTenant("org_b", (tx) => getMetrics(tx, "org_b", range()))).counts.solved).toBe(0);
  expect((await metrics({ from: new Date(0), to: new Date(1) })).counts.solved).toBe(0);
});

test("the CSV has one line for each ticket and nothing a customer wrote", async () => {
  await solved("customer_yes");
  const csv = await withTenant(org, (tx) => exportCsv(tx, org, range()));
  expect(csv.trim().split("\r\n")).toEqual([
    "ticket,source,type,priority,status,created,first_reply,resolution,evidence,handled_by,solved,ai_cost_usd",
    expect.stringMatching(/^1,native,,normal,solved,\S+Z,\S+Z,confirmed,customer_link,human,\S+Z,0$/)]);
  expect(csv).not.toContain("SECRET");
  await expect(GET(new Request("http://localhost/api/results"))).rejects.toThrow("redirect /sign-in");
});

async function drafted() {
  const job = await ticketFrom("Question");
  await runAgent(job, new FakeModelClient([json(triaged()), text("The AI answer"), json({ claims: [] })]));
  return job;
}
test("new organisations start in shadow for every type, where the ticket shows no draft", async () => {
  const { ticketId, messageId } = await drafted();
  const shown = () => withTenant(org, async (tx) => (await getTicket(tx, org, 1))!.draft);
  expect(await withTenant(org, (tx) => getMode(tx, org, "how_to"))).toBe("shadow");
  expect(await withTenant(org, (tx) => getMode(tx, org, null))).toBe("shadow");
  expect(await shown()).toBeNull();
  await withTenant(org, (tx) => setMode(tx, org, "u1", "how_to", "approve"));
  expect(await shown()).toMatchObject({ body: "The AI answer" });
  await withTenant(org, (tx) => setMode(tx, org, "u1", "how_to", "shadow"));
  expect(await shown()).toBeNull();

  await withTenant(org, (tx) => replyToTicket(tx, org, { ticketId, userId: "u1", bodyText: "Our answer", lastSeenMessageId: messageId, now: new Date() }));
  expect(await withTenant(org, (tx) => compareDrafts(tx, org))).toMatchObject([{ number: 1, draft: "The AI answer", sent: "Our answer" }]);
});

test("used drafts are grouped by how much they were changed", async () => {
  for (const bodyText of ["The AI answer", "The AI answers", "Something else entirely"]) {
    const { ticketId, messageId } = await drafted();
    const draft = (await withTenant(org, (tx) => tx.select().from(drafts))).find((d) => d.ticketId === ticketId)!;
    await withTenant(org, (tx) => replyToTicket(tx, org, { ticketId, userId: "u1", bodyText, draftId: draft.id, lastSeenMessageId: messageId, now: new Date() }));
  }
  expect((await metrics()).counts).toMatchObject({ unchanged: 1, edited: 1, rewritten: 1 });
});

test("only admins change modes or open the comparison, and auto cannot be chosen", async () => {
  const { default: Compare } = await import("../../src/app/(app)/results/drafts/page");
  const owner = await signedInUser("owner@acme.com"), { id } = await createOrg(owner, "acme");
  const member = await joinOrg(owner, id, "m@acme.com", "member");
  const form = (mode: string) => { const f = new FormData(); f.set("ticketType", "how_to"); f.set("mode", mode); return f; };
  request.headers = member.headers;
  await expect(setModeAction(form("approve"))).rejects.toThrow(/permission/);
  await expect(Compare()).rejects.toThrow("not found");
  request.headers = owner.headers;
  await expect(setModeAction(form("auto"))).rejects.toThrow();
  await setModeAction(form("approve"));
  expect(await withTenant(id, (tx) => getMode(tx, id, "how_to"))).toBe("approve");
});
