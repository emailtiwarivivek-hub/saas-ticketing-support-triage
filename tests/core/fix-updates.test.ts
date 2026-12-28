import { ConflictError } from "../../src/core/errors";
import { listFixes, sendFixUpdates } from "../../src/core/fix-updates";
import { saveLink } from "../../src/core/issues";
import { getConnection } from "../../src/connectors/connections";
import { issues, messages, resolutions, tickets, webhookEvents } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { checkAllIssues, onIssueChanged } from "../../src/worker/issue-changed";
import { resetDb } from "../helpers/db";
import { connect, fakeLinear, node } from "../helpers/linear";
import { ticketFrom } from "../helpers/tickets";

const org = "org_a";
let state: string, issueId: string, ids: string[];
beforeEach(async () => {
  await resetDb();
  await connect();
  state = "started";
  fakeLinear(() => ({ issues: { nodes: [node({ state })] } }));
  const { id: connectionId } = (await getConnection(org, "linear"))!;
  ids = [];
  for (const name of ["Dana", "Sam", "Lee"]) {
    const { ticketId } = await ticketFrom(`Export fails for ${name}`, { name, email: `${name.toLowerCase()}@${name.toLowerCase()}.com` });
    await withTenant(org, (tx) => saveLink(tx, org, ticketId, connectionId, { externalId: "issue_1", key: "ENG-1", url: "https://linear.app/x", title: "Export fails", state: "open" }));
    ids.push(ticketId);
  }
  issueId = (await withTenant(org, (tx) => tx.select().from(issues)))[0].id;
});
afterEach(() => vi.unstubAllGlobals());

let delivery = 0;
async function webhook(now: string) {
  state = now;
  const [event] = await withTenant(org, (tx) => tx.insert(webhookEvents)
    .values({ orgId: org, provider: "linear", deliveryId: String(delivery++), payload: { type: "Issue", action: "update", id: "issue_1" } }).returning());
  return () => onIssueChanged({ orgId: org, eventId: event.id });
}
const fixes = () => withTenant(org, (tx) => listFixes(tx, org));
const announce = (ticketIds = ids, releaseNote = "Exports now have no limit.") =>
  withTenant(org, (tx) => sendFixUpdates(tx, org, { issueId, releaseNote, ticketIds, userId: "u1", now: new Date() }));
const replies = async () => (await withTenant(org, (tx) => tx.select().from(messages).orderBy(messages.seq))).filter((m) => m.kind === "reply");

test("completing an issue lists its tickets and sends nothing", async () => {
  expect(await fixes()).toEqual([]);
  await (await webhook("completed"))();
  expect(await fixes()).toMatchObject([{ key: "ENG-1", tickets: [{ number: 1, name: "Dana" }, { number: 2 }, { number: 3 }] }]);
  expect(await replies()).toEqual([]);
});

test("three tickets get three separate messages, with one question each, and are solved", async () => {
  await (await webhook("completed"))();
  await announce();
  const sent = await replies();
  expect(sent).toHaveLength(3);
  expect(new Set(sent.map((m) => m.ticketId)).size).toBe(3);
  expect(sent[0].bodyText).toBe("Hi Dana,\n\nThe problem you reported is fixed.\n\nExports now have no limit.\n\nDid this solve your problem?");
  expect(sent[0].bodyText).not.toMatch(/Sam|Lee/);
  const asked = await withTenant(org, (tx) => tx.select().from(resolutions));
  expect(asked.map((r) => [r.state, r.requestMessageId]).sort()).toEqual(sent.map((m) => ["awaiting", m.id]).sort());
  expect((await withTenant(org, (tx) => tx.select().from(tickets))).every((t) => t.status === "solved")).toBe(true);
});

test("complete, reopen, complete does not send twice, and a second click sends nothing", async () => {
  await (await webhook("completed"))();
  const clicks = await Promise.allSettled([announce(ids.slice(0, 2)), announce(ids.slice(0, 2))]);
  expect(clicks.map((c) => c.status).sort()).toEqual(["fulfilled", "rejected"]);
  await (await webhook("started"))();
  expect(await fixes()).toEqual([]);
  await expect(announce([ids[2]])).rejects.toThrow(ConflictError);
  await (await webhook("completed"))();
  expect((await fixes())[0].tickets.map((t) => t.number)).toEqual([3]);
  await expect(announce()).rejects.toThrow(ConflictError);
  expect(await replies()).toHaveLength(2);
});

test("a cancelled issue is never announced as fixed", async () => {
  await (await webhook("canceled"))();
  expect(await fixes()).toEqual([]);
  await expect(announce()).rejects.toThrow(ConflictError);
});

test("webhooks out of order end in the state Linear has now", async () => {
  const completed = await webhook("completed"), reopened = await webhook("started");
  await reopened();
  await completed();
  expect(await fixes()).toEqual([]);
});

test("the daily check catches a missed webhook", async () => {
  state = "completed";
  await checkAllIssues();
  expect(await fixes()).toHaveLength(1);
});
