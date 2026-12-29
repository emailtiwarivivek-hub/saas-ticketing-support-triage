import { eq } from "drizzle-orm";
import { Pool } from "pg";
import { runAgent } from "../../src/agent/pipeline";
import { findSimilarTickets } from "../../src/agent/tools/find-similar";
import { deleteOrgAction, eraseCustomerAction, setRetentionAction } from "../../src/app/(app)/settings/data/actions";
import { GET } from "../../src/app/api/export/route";
import { submitForm } from "../../src/connectors/form/submit";
import { getConnection } from "../../src/connectors/connections";
import { answerQuestion } from "../../src/core/confirm";
import { ERASE_RULES, eraseContact, findContact } from "../../src/core/erase";
import { exportOrg } from "../../src/core/export";
import { listFixes } from "../../src/core/fix-updates";
import { saveLink } from "../../src/core/issues";
import { getMetrics } from "../../src/core/metrics";
import { getTicket, listTickets } from "../../src/core/queries";
import { applyRetention } from "../../src/core/retention";
import { addNote, replyToTicket, updateTicket } from "../../src/core/tickets";
import { propose } from "../../src/core/actions";
import { contacts, handoffBriefs, messages, tickets } from "../../src/db/schema";
import { systemPool } from "../../src/db/client";
import { withTenant } from "../../src/db/tenant";
import type { OutgoingEmail } from "../../src/email/mailer";
import { sendReply } from "../../src/worker/send-reply";
import { settleResolution } from "../../src/worker/settle-resolution";
import { createOrg, joinOrg, signedInUser } from "../helpers/auth";
import { queuedJobs, resetDb } from "../helpers/db";
import { connect, fakeLinear } from "../helpers/linear";
import { brief, FakeModelClient, json, text, triaged } from "../helpers/model";
import { customerSays, ticketFrom } from "../helpers/tickets";

const request = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => request.headers }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${to}`); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const owner = new Pool({ connectionString: process.env.OWNER_DATABASE_URL, max: 1, allowExitOnIdle: true });
const org = "org_a", user = { type: "user" as const, id: "u1" }, EMAIL = "zelda@private.example", SECRET = "XYZZY-SECRET";
beforeEach(async () => { await resetDb(); request.headers = new Headers(); });
afterEach(() => vi.unstubAllGlobals());

/** Every place in the database whose text contains `needle`, as table names. */
async function search(needle: string): Promise<string[]> {
  const { rows } = await owner.query<{ s: string; t: string }>(`select schemaname as s, tablename as t from pg_tables where schemaname in ('app', 'auth', 'control')`);
  const found = [];
  for (const { s, t } of rows) {
    // The owner is limited by row-level security too, so look as each organisation.
    await owner.query("select set_config('app.org_id', $1, false)", [org]);
    if ((await owner.query(`select 1 from ${s}."${t}" x where x::text ilike $1 limit 1`, [`%${needle}%`])).rowCount) found.push(t);
  }
  if ((await systemPool.query("select 1 from pgboss.job where data::text ilike $1 limit 1", [`%${needle}%`])).rowCount) found.push("job");
  return found.sort();
}

async function customer() {
  const now = new Date();
  const job = await ticketFrom(`${SECRET} export fails. ${EMAIL}`, { email: EMAIL, name: `Zelda ${SECRET}`, subject: `${SECRET} export` });
  await runAgent(job, new FakeModelClient([json(triaged({ summary: SECRET })), text(`Answer ${SECRET}`), json({ claims: [{ text: SECRET, supported: true, reason: SECRET }] })]));
  const { ticketId, messageId } = job;
  await withTenant(org, async (tx) => {
    await propose(tx, org, ticketId, "create_issue", { title: SECRET, steps: "s", expected: "e", actual: "a", environment: "" }, SECRET, []);
    await tx.execute(`insert into app.attachments (org_id, message_id, filename, content_type, size_bytes, content) values ('${org}', '${messageId}', '${SECRET}.txt', 'text/plain', 1, 'x')`);
    await tx.execute(`insert into app.inbound_emails (org_id, provider_message_id, payload) values ('${org}', 'p1', '{"FromFull":{"Email":"Zelda@Private.example"},"TextBody":"${SECRET}"}')`);
    await addNote(tx, org, { ticketId, userId: "u1", bodyText: `Note ${SECRET}`, now });
    await replyToTicket(tx, org, { ticketId, userId: "u1", bodyText: `Reply ${SECRET}`, lastSeenMessageId: messageId, now });
    await updateTicket(tx, org, ticketId, { status: "solved" }, user, now);
  });
  return job;
}
const erase = async (email = EMAIL) => eraseContact(org, (await withTenant(org, (tx) => findContact(tx, org, email)))!.id, user);

test("every table has a rule for erasing a customer", async () => {
  const { rows } = await owner.query<{ t: string }>("select tablename as t from pg_tables where schemaname = 'app' order by 1");
  expect(Object.keys(ERASE_RULES).sort()).toEqual(rows.map((r) => r.t));
});

test("after erasing a customer, neither address nor words are anywhere in the database", async () => {
  await customer();
  expect(await search(SECRET)).toEqual(["action_proposals", "attachments", "contacts", "drafts", "inbound_emails", "messages", "tickets", "triage_results"]);
  expect(await erase()).toEqual({ tickets: 1, issues: [], mentionedIn: [] });
  expect(await search(SECRET)).toEqual([]);
  expect(await search(EMAIL)).toEqual([]);
  expect(await search("zelda")).toEqual([]);
});

test("past results do not change, and the ticket is gone from every screen", async () => {
  const { ticketId } = await customer();
  const range = { from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 86_400_000) };
  const metrics = () => withTenant(org, (tx) => getMetrics(tx, org, range));
  const before = await metrics();
  await erase();
  expect(await metrics()).toEqual(before);
  expect((await withTenant(org, (tx) => listTickets(tx, org, { view: "all", userId: "u1" }))).items).toEqual([]);
  expect(await withTenant(org, (tx) => getTicket(tx, org, 1))).toBeNull();
  await expect(withTenant(org, (tx) => addNote(tx, org, { ticketId, userId: "u1", bodyText: "n", now: new Date() }))).rejects.toThrow(/not found/);
  expect((await findSimilarTickets.run({ orgId: org, ticketId: crypto.randomUUID(), contactId: "c" }, { query: "erased export" })).sources).toEqual([]);
  const [settle] = await queuedJobs("settle-resolution");
  await settleResolution(settle.data, new Date());
  expect((await metrics()).counts.unconfirmed).toBe(1);
});

test("waiting replies are not sent, waiting agent work stops, and the customer's link stops working", async () => {
  await customer();
  const sent: OutgoingEmail[] = [], mailer = { send: async (m: OutgoingEmail) => { sent.push(m); } };
  const [reply, question] = await queuedJobs("send-reply");
  await systemPool.query(`insert into auth.organization (id, name, slug, created_at) values ('${org}', 'Acme', 'acme', now())`);
  await sendReply(question.data, mailer);
  const token = /resolved\/([0-9a-f]{64})/.exec(sent[0].text)![1];
  const next = await ticketFrom("second", { email: EMAIL });
  await erase();
  await sendReply(reply.data, mailer);
  expect(sent).toHaveLength(1);
  await runAgent(next, new FakeModelClient([]));
  expect(await answerQuestion(token, true, new Date())).toBe(false);
});

test("a new email from an erased customer starts a new ticket", async () => {
  const { ticketId } = await customer();
  await erase();
  const again = await ticketFrom("Hello again", { email: EMAIL });
  expect(again.ticketId).not.toBe(ticketId);
  expect(await withTenant(org, (tx) => findContact(tx, org, EMAIL))).toMatchObject({ tickets: 1 });
});

test("their words in other tickets: own messages are erased, quotes by the agent too, and mentions are reported", async () => {
  const { ticketId } = await customer();
  const other = await ticketFrom("Mine", { email: "sam@y.com" });
  await customerSays(other, `${SECRET} me too`, false, EMAIL);
  const third = await ticketFrom(`Fwd from ${EMAIL.toUpperCase()}`, { email: "sam@y.com" });
  await withTenant(org, (tx) => tx.insert(handoffBriefs).values({ orgId: org, ticketId: third.ticketId, messageId: third.messageId,
    content: { ...brief(), evidence: [{ text: SECRET, source: "Solved ticket", sourceId: ticketId }, { text: "kept", source: "Conversation", sourceId: "conversation" }] } }));
  expect((await erase()).mentionedIn).toEqual([3]);
  expect(await search(SECRET)).toEqual([]);
  expect(await search("kept")).toEqual(["handoff_briefs"]);
  expect((await withTenant(org, (tx) => tx.select().from(messages).where(eq(messages.ticketId, other.ticketId)))).map((m) => m.bodyText).sort()).toEqual(["", "Mine"]);
});

test("linked issues are listed for the person to check, and an erased customer is never told about a fix", async () => {
  const { ticketId } = await customer();
  await connect();
  const { id } = (await getConnection(org, "linear"))!;
  await withTenant(org, (tx) => saveLink(tx, org, ticketId, id, { externalId: "i", key: "ENG-1", url: "https://linear.app/x", title: "t", state: "completed" }));
  expect(await withTenant(org, (tx) => listFixes(tx, org))).toHaveLength(1);
  expect((await erase()).issues).toEqual([{ key: "ENG-1", url: "https://linear.app/x" }]);
  expect(await withTenant(org, (tx) => listFixes(tx, org))).toEqual([]);
});

test("the export has every table of one organisation, nothing of another, and no access keys", async () => {
  await customer();
  await connect();
  await ticketFrom("OTHER-ORG", { orgId: "org_b" });
  const lines: { table: string; row: Record<string, unknown> }[] = [];
  for await (const l of exportOrg(org)) lines.push(JSON.parse(l));
  const seen = new Set(lines.map((l) => l.table));
  const { rows } = await owner.query<{ t: string }>("select tablename as t from pg_tables where schemaname = 'app'");
  for (const { t } of rows) {
    await owner.query("select set_config('app.org_id', $1, false)", [org]);
    if ((await owner.query(`select 1 from app."${t}"`)).rowCount) expect(seen).toContain(t);
  }
  expect(lines.every((l) => l.row.org_id === org)).toBe(true);
  expect(JSON.stringify(lines)).not.toMatch(/OTHER-ORG|credentials/);
  expect(lines.filter((l) => l.table === "messages")).toHaveLength((await withTenant(org, (tx) => tx.select().from(messages))).length);
});

test("the export reads past one page", async () => {
  await withTenant(org, (tx) => tx.insert(contacts).values(Array.from({ length: 401 }, (_, i) => ({ orgId: org, email: `c${i}@x.com`, name: "C" }))));
  let n = 0;
  for await (const l of exportOrg(org)) if (l.startsWith('{"table":"contacts"')) n++;
  expect(n).toBe(401);
});

test("retention erases only tickets solved before the chosen period", async () => {
  await customer();
  const open = await ticketFrom("still open", { email: "sam@y.com" });
  const months = (n: number) => { const d = new Date(); d.setUTCMonth(d.getUTCMonth() + n); return d; };
  await applyRetention(org, months(23));
  expect(await search(SECRET)).not.toEqual([]);
  await applyRetention(org, new Date(months(24).getTime() + 86_400_000));
  expect(await search(SECRET)).toEqual([]);
  expect(await search(EMAIL)).toEqual([]);
  expect((await withTenant(org, (tx) => tx.select().from(tickets).where(eq(tickets.id, open.ticketId))))[0]).toMatchObject({ erasedAt: null, subject: "Help" });
  expect(await search("sam@y.com")).toEqual(["contacts"]);
});

describe("permissions and deleting an organisation", () => {
  const form = (values: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(values)) f.set(k, v); return f; };

  test("members can do none of it, and only an owner who types the name can delete", async () => {
    const boss = await signedInUser("owner@acme.com"), { id } = await createOrg(boss, "acme");
    const admin = await joinOrg(boss, id, "admin@acme.com", "admin"), member = await joinOrg(boss, id, "m@acme.com", "member");
    request.headers = member.headers;
    expect((await GET(new Request("http://localhost/api/export"))).status).toBe(403);
    await expect(eraseCustomerAction(crypto.randomUUID())).rejects.toThrow(/permission/);
    await expect(setRetentionAction(form({ months: "6" }))).rejects.toThrow(/permission/);
    request.headers = admin.headers;
    expect(await (await GET(new Request("http://localhost/api/export"))).text()).toContain('"table":"members"');
    await expect(setRetentionAction(form({ months: "7" }))).rejects.toThrow();
    await setRetentionAction(form({ months: "6" }));
    await expect(deleteOrgAction({}, form({ name: "acme" }))).rejects.toThrow(/permission/);
    request.headers = boss.headers;
    expect((await deleteOrgAction({}, form({ name: "acm" }))).error).toMatch(/does not match/);
    expect((await systemPool.query("select 1 from auth.organization")).rowCount).toBe(1);
  });

  test("deleting removes every row and job of that organisation only, and its address stays blocked", async () => {
    fakeLinear(() => ({}));
    const boss = await signedInUser("owner@acme.com"), { id } = await createOrg(boss, "acme");
    const both = await joinOrg(boss, id, "both@acme.com", "member");
    const other = await createOrg(both, "other");
    await connect(id);
    for (const orgId of [id, other.id]) {
      const { ticketId, messageId } = await ticketFrom("hello", { orgId });
      await withTenant(orgId, async (tx) => {
        await replyToTicket(tx, orgId, { ticketId, userId: "u1", bodyText: "r", lastSeenMessageId: messageId, now: new Date() });
        await updateTicket(tx, orgId, ticketId, { status: "solved" }, user, new Date());
      });
    }
    request.headers = boss.headers;
    await expect(deleteOrgAction({}, form({ name: "acme" }))).rejects.toThrow("redirect /sign-in");

    const { rows } = await owner.query<{ t: string }>("select tablename as t from pg_tables where schemaname = 'app'");
    for (const { t } of rows) {
      await owner.query("select set_config('app.org_id', $1, false)", [id]);
      expect([t, (await owner.query(`select 1 from app."${t}"`)).rowCount]).toEqual([t, 0]);
    }
    expect((await systemPool.query("select 1 from pgboss.job where data->>'orgId' = $1", [id])).rowCount).toBe(0);
    expect((await systemPool.query('select email from auth."user"')).rows).toEqual([{ email: "both@acme.com" }]);
    expect(await withTenant(other.id, (tx) => tx.select().from(tickets))).toHaveLength(1);
    expect((await submitForm("acme", { name: "a", email: "a@b.com", subject: "s", message: "m", website: "" }, "ip", new Date())).error).toMatch(/no longer in use/);
    await expect(createOrg(both, "acme")).rejects.toThrow(/taken/);
  });
});
