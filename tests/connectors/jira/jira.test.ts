import * as actions from "../../../src/app/(app)/settings/connections/actions";
import { GET } from "../../../src/app/api/oauth/[provider]/callback/route";
import { POST } from "../../../src/app/api/webhooks/jira/route";
import { disconnect, getConnection } from "../../../src/connectors/connections";
import { getTracker } from "../../../src/connectors/issue-tracker";
import { readSite } from "../../../src/connectors/jira/api";
import { toDocument } from "../../../src/connectors/jira/document";
import { saveLink } from "../../../src/core/issues";
import { issues, webhookEvents } from "../../../src/db/schema";
import { withTenant } from "../../../src/db/tenant";
import { alertConnection } from "../../../src/worker/connection-alert";
import { checkAllIssues, onIssueChanged } from "../../../src/worker/issue-changed";
import type { OutgoingEmail } from "../../../src/email/mailer";
import { createOrg, signedInUser } from "../../helpers/auth";
import { queuedJobs, resetDb } from "../../helpers/db";
import { JIRA_SITE } from "../../helpers/fake-jira";
import { orgRow } from "../../helpers/it";
import { connectJira, fakeJira } from "../../helpers/jira";
import { ticketFrom } from "../../helpers/tickets";

const request = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => request.headers }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${to}`); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

beforeEach(async () => { await resetDb(); request.headers = new Headers(); });
afterEach(() => vi.unstubAllGlobals());

const days = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
const events = (orgId = "org_a") => withTenant(orgId, (tx) => tx.select().from(webhookEvents));
const states = async () => (await withTenant("org_a", (tx) => tx.select().from(issues))).map((i) => i.state);
/** A ticket linked to a new issue in Jira. */
async function linked(jira: ReturnType<typeof fakeJira>) {
  const { id, key, summary } = jira.add(), { ticketId } = await ticketFrom("Export fails"), connectionId = (await getConnection("org_a", "jira"))!.id;
  await withTenant("org_a", (tx) => saveLink(tx, "org_a", ticketId, connectionId, { externalId: id, key, url: `https://${JIRA_SITE}/browse/${key}`, title: summary, state: "open" }));
  return id;
}

test("text converts to Jira's document format without losing lists or code blocks", () => {
  const item = (text: string) => ({ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
  expect(toDocument("**Steps**\nOpen it\n1. First\n2) Second\n- a\n* b\n\n```sql\nselect 1;\n\n- not a list\n```\nSee [ticket](https://x.test/1) now\r\n").content).toEqual([
    { type: "paragraph", content: [{ type: "text", text: "Steps", marks: [{ type: "strong" }] }, { type: "hardBreak" }, { type: "text", text: "Open it" }] },
    { type: "orderedList", content: [item("First"), item("Second")] },
    { type: "bulletList", content: [item("a"), item("b")] },
    { type: "codeBlock", attrs: { language: "sql" }, content: [{ type: "text", text: "select 1;\n\n- not a list" }] },
    { type: "paragraph", content: [{ type: "text", text: "See " }, { type: "text", text: "ticket", marks: [{ type: "link", attrs: { href: "https://x.test/1" } }] }, { type: "text", text: " now" }] },
  ]);
  expect(toDocument("```\nnever closed").content).toEqual([{ type: "codeBlock", content: [{ type: "text", text: "never closed" }] }]);
  expect(toDocument("[bad](javascript:alert(1))").content[0].content).toEqual([{ type: "text", text: "[bad](javascript:alert(1))" }]);
});

test("an address can only be a Jira Cloud site", () => {
  for (const typed of ["acme", "ACME.atlassian.net", "https://acme.atlassian.net/jira/software"]) expect(readSite(typed)).toBe(JIRA_SITE);
  for (const typed of ["", "evil.test", "acme.atlassian.net.evil.test", "a b", "acme@evil"]) expect(readSite(typed)).toBeNull();
});

test("required custom fields are shown as a clear setup error, without Jira's words", async () => {
  await connectJira();
  const jira = fakeJira(), tracker = (await getTracker("org_a"))!;
  jira.required = { customfield_1: "Cost centre", customfield_2: "Team" };
  const error = await tracker.createIssue({ title: "T", body: "B", idempotencyKey: "k" }).catch((e) => e);
  expect(error.detail).toBe('Jira asks for something we do not fill in, for "Bug": Cost centre, Team. A Jira admin can make this optional or give it a default value.');
  expect(JSON.stringify(error)).not.toContain("SECRET");
  jira.issueTypes = [];
  expect((await tracker.createIssue({ title: "T", body: "B", idempotencyKey: "k" }).catch((e) => e)).detail).toContain("Check the project");
});

test("nothing in a ticket can change the search, and what counts as dropped is read from the resolution", async () => {
  await connectJira();
  const jira = fakeJira(), tracker = (await getTracker("org_a"))!;
  await tracker.search('export" OR project = "HR" -- crash!');
  expect(jira.asked.at(-1)!.body!.jql).toBe('project = "10000" AND text ~ "export OR project OR crash"');
  expect(await tracker.search("?? a")).toEqual([]);
  const { id } = jira.add();
  for (const [resolution, state] of [["Done", "completed"], [null, "completed"], ["Fixed", "completed"], ["Won’t Do", "cancelled"], ["Won't Fix", "cancelled"], ["Duplicate", "cancelled"], ["Cannot Reproduce", "cancelled"], ["Declined", "cancelled"]] as const) {
    jira.finish(id, resolution);
    expect([resolution, (await tracker.getIssue(id))!.state]).toEqual([resolution, state]);
  }
});

describe("webhooks", () => {
  const hook = (event: { body: string; headers: Record<string, string> }) => POST(new Request("http://localhost/api/webhooks/jira", { method: "POST", ...event })).then((r) => r.status);

  test("forged ones are rejected", async () => {
    await connectJira();
    const jira = fakeJira(), good = jira.event("10001"), now = Math.floor(Date.now() / 1000);
    expect(await hook({ ...good, headers: {} })).toBe(401);
    for (const o of [{ secret: "wrong" }, { alg: "none" }, { claims: { exp: now - 1 } }, { claims: { iat: now + 3600 } }, { at: Date.now() - 25 * 3_600_000 }]) expect(await hook(jira.event("10001", o))).toBe(401);
    const [head, payload] = good.headers.authorization.split(".");
    expect(await hook({ ...good, headers: { authorization: `${head}.${payload}.` } })).toBe(401);
    expect(await hook(jira.event("1/../2"))).toBe(401);
    expect(await events()).toEqual([]);
  });

  test("a finished issue is read again and stored once, without its text", async () => {
    await connectJira();
    const jira = fakeJira(), id = await linked(jira);
    jira.finish(id);
    expect(await hook(jira.event(id))).toBe(200);
    expect(await hook(jira.event(id))).toBe(200);
    expect(await hook(jira.event(id, { site: "other.atlassian.net", delivery: "d2" }))).toBe(200);
    expect(await events()).toEqual([expect.objectContaining({ provider: "jira", deliveryId: "d1", payload: { type: "jira:issue_updated", id } })]);
    for (const { data } of await queuedJobs("issue-changed")) await onIssueChanged(data);
    expect(await states()).toEqual(["completed"]);
  });

  test("a daily check catches missed changes", async () => {
    await connectJira({ webhookId: "7", webhookExpiresAt: days(25) });
    const jira = fakeJira(), id = await linked(jira);
    jira.finish(id, "Won't Do");
    await checkAllIssues();
    expect(await states()).toEqual(["cancelled"]);
    expect(jira.asked.some((a) => a.path.includes("/webhook"))).toBe(false);
  });

  test("they are renewed when 10 days remain, replaced when gone, and an alert is raised if neither works", async () => {
    await orgRow();
    await connectJira({ webhookId: "7", webhookExpiresAt: days(9) });
    const jira = fakeJira(), settings = async () => (await getConnection("org_a", "jira"))!.settings;
    await checkAllIssues();
    expect(await settings()).toMatchObject({ webhookId: "7", webhookExpiresAt: expect.stringContaining(days(30).slice(0, 10)), teamId: "10000" });
    expect(await queuedJobs("connection-alert")).toEqual([]);

    await connectJira({ webhookId: "7", webhookExpiresAt: days(-1) });
    jira.control.before = (method, path) => method === "PUT" && path.includes("/webhook") ? Response.json({}, { status: 400 }) : undefined;
    await checkAllIssues();
    expect((await settings()).webhookId).toBe(String(jira.webhooks[0].id));
    expect(jira.webhooks[0].jqlFilter).toBe("project in (10000)");

    await connectJira({ webhookId: "7", webhookExpiresAt: days(9) });
    jira.webhookAnswer = "refused";
    await checkAllIssues();
    const [{ data }] = await queuedJobs("connection-alert"), sent: OutgoingEmail[] = [];
    await alertConnection(data, { send: async (m) => { sent.push(m); } });
    expect(sent).toEqual([expect.objectContaining({ to: "zoe@acme.test", text: expect.stringContaining("found only once a day") })]);
  });
});

test("connecting uses the site that was named, watches its projects, and disconnecting stops that", async () => {
  const owner = await signedInUser("owner@acme.com"), org = await createOrg(owner, "acme"), jira = fakeJira();
  request.headers = owner.headers;
  const start = async (account: string) => {
    const form = new FormData();
    form.set("provider", "jira"); form.set("account", account);
    const url = new URL((await actions.connectAction({}, form).catch((e) => e as Error) as Error).message.replace("redirect ", ""));
    expect(url.origin).toBe("https://auth.atlassian.com");
    expect(url.searchParams.get("scope")).toBe("read:jira-work write:jira-work manage:jira-webhook offline_access");
    return GET(new Request(`http://localhost/api/oauth/jira/callback?code=c&state=${url.searchParams.get("state")}`), { params: Promise.resolve({ provider: "jira" }) }).then((r) => new URL(r.headers.get("location")!).searchParams.get("result"));
  };
  expect(await start("nobody-allowed-this")).toBe("account");
  expect(await getConnection(org.id, "jira")).toBeNull();
  expect(await start("acme")).toBe("connected");
  const connection = (await getConnection(org.id, "jira"))!;
  expect(connection).toMatchObject({ account: JIRA_SITE, settings: { cloudId: "cloud-1", teamId: "10000", webhookId: String(jira.webhooks[0].id) } });
  await disconnect(org.id, owner.id, connection.id);
  expect(jira.webhooks).toEqual([]);
});
