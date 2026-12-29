import * as actions from "../../src/app/(app)/tickets/[number]/actions";
import * as companyActions from "../../src/app/(app)/settings/companies/actions";
import * as refundActions from "../../src/app/(app)/settings/refunds/actions";
import * as employeeActions from "../../src/app/(app)/settings/employees/actions";
import * as systemActions from "../../src/app/(app)/settings/systems/actions";
import { GET } from "../../src/app/api/attachments/[id]/route";
import { addCustomerMessage, createTicket } from "../../src/core/tickets";
import { attachments, messages } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { createOrg, joinOrg, signedInUser } from "../helpers/auth";
import { resetDb } from "../helpers/db";

const request = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => request.headers }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${to}`); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const now = new Date("2027-01-04T09:00:00Z");
const message = { bodyText: "b", emailMessageId: null, isAutomated: false,
  attachments: [{ filename: "évil \"x\".html", contentType: "text/html", content: Buffer.from("<script>") }] };
const create = (orgId: string) => withTenant(orgId, (tx) => createTicket(tx, orgId, {
  contactEmail: "dana@x.com", contactName: "Dana", subject: "s", message, now }));
async function signIn(slug: string) {
  const owner = await signedInUser(`owner@${slug}.com`);
  const org = await createOrg(owner, slug);
  return { orgId: org.id, ...owner };
}
const download = (id: string) => GET(new Request("http://localhost"), { params: Promise.resolve({ id }) });
const attachmentOf = async (orgId: string) =>
  (await withTenant(orgId, (tx) => tx.select({ id: attachments.id }).from(attachments)))[0].id;

beforeEach(async () => { await resetDb(); request.headers = new Headers(); });

test("every server action and download rejects a signed-out caller", async () => {
  expect(Object.keys(actions)).toHaveLength(12);
  for (const action of Object.values(actions))
    await expect((action as (i: unknown) => Promise<unknown>)({})).rejects.toThrow("redirect /sign-in");
  await expect(download(crypto.randomUUID())).rejects.toThrow("redirect /sign-in");
});

test("only admins can change refund limits and the return policy, and wrong amounts are refused", async () => {
  const form = (values: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(values)) f.set(k, v); return f; };
  const limits = { currency: "eur", perRefund: "50", perDay: "100", maxOrderAgeDays: "60" }, policy = { windowDays: "30", conditions: "", excludedTags: "a, b,a", returnShippingPaidBy: "store" };
  const all = [() => refundActions.saveLimitsAction({}, form(limits)), () => refundActions.savePolicyAction({}, form(policy))];
  expect(all).toHaveLength(Object.keys(refundActions).length);
  for (const run of all) await expect(run()).rejects.toThrow("redirect /sign-in");
  const owner = await signIn("acme");
  request.headers = (await joinOrg(owner, owner.orgId, "m@acme.com", "member")).headers;
  for (const run of all) await expect(run()).rejects.toThrow(/permission/);
  request.headers = owner.headers;
  for (const run of all) expect(await run()).toEqual({ saved: true });
  for (const bad of [{ perRefund: "-1" }, { perRefund: "1e3" }, { perRefund: "5,00" }, { perRefund: "101" }, { currency: "XXQ" }, { maxOrderAgeDays: "1.5" }])
    expect(await refundActions.saveLimitsAction({}, form({ ...limits, ...bad }))).toEqual({ error: expect.any(String) });
});

test("only admins can change companies", async () => {
  const form = new FormData(); form.set("name", "Acme"); form.set("domain", "acme.test"); form.set("vip", "on");
  expect(Object.keys(companyActions)).toEqual(["saveCompanyAction"]);
  const run = () => companyActions.saveCompanyAction({}, form);
  await expect(run()).rejects.toThrow("redirect /sign-in");
  const owner = await signIn("acme");
  request.headers = (await joinOrg(owner, owner.orgId, "m@acme.com", "member")).headers;
  await expect(run()).rejects.toThrow(/permission/);
  request.headers = owner.headers;
  expect(await run()).toEqual({ saved: true });
  expect(await run()).toEqual({ error: "Acme already has this domain." });
  form.set("domain", "not a domain");
  expect(await run()).toEqual({ error: "Enter an email domain like acme.com." });
});

test("only admins can change employees and systems", async () => {
  const system = new FormData();
  system.set("name", "Wiki"); system.set("levels", "Read"); system.set("owner", "");
  const all = [() => employeeActions.previewAction("x"), () => employeeActions.importAction("x", true), () => systemActions.saveSystemAction({}, system)];
  expect(all).toHaveLength(Object.keys(employeeActions).length + Object.keys(systemActions).length);
  for (const run of all) await expect(run()).rejects.toThrow("redirect /sign-in");
  const owner = await signIn("acme");
  request.headers = (await joinOrg(owner, owner.orgId, "m@acme.com", "member")).headers;
  for (const run of all) await expect(run()).rejects.toThrow(/permission/);
  request.headers = owner.headers;
  expect(await systemActions.saveSystemAction({}, system)).toEqual({ saved: true });
  expect(await systemActions.saveSystemAction({}, system)).toEqual({ error: "There is already a system with this name." });
});

test("a reply is saved; empty and conflicting ones are rejected", async () => {
  const { orgId, headers } = await signIn("acme");
  request.headers = headers;
  const { ticketId, messageId } = await create(orgId);
  const send = (bodyText: string) => actions.sendReplyAction({ ticketId, bodyText, lastSeenMessageId: messageId });
  expect(await send(" \n ")).toEqual({ error: "Write a message first." });
  expect(await actions.addNoteAction({ ticketId, bodyText: "" })).toEqual({ error: "Write a message first." });
  await withTenant(orgId, (tx) => addCustomerMessage(tx, orgId, ticketId, "dana@x.com", { ...message, attachments: [] }, now));
  expect((await send("hello")).error).toMatch(/changed while you were writing/);
  expect(await withTenant(orgId, (tx) => tx.select().from(messages))).toHaveLength(2);
});

test("another organisation's ticket and attachment are not found", async () => {
  const other = await signIn("other");
  const { ticketId, messageId } = await create(other.orgId);
  request.headers = (await signIn("acme")).headers;
  expect(await actions.sendReplyAction({ ticketId, bodyText: "x", lastSeenMessageId: messageId })).toEqual({ error: "Ticket not found." });
  expect(await actions.updateTicketAction({ ticketId, status: "solved" })).toEqual({ error: "Ticket not found." });
  expect((await download(await attachmentOf(other.orgId))).status).toBe(404);
  expect((await download("nonsense")).status).toBe(404);
});

test("attachments download and are never displayed", async () => {
  const { orgId, headers } = await signIn("acme");
  request.headers = headers;
  await create(orgId);
  const response = await download(await attachmentOf(orgId));
  expect(await response.text()).toBe("<script>");
  expect(response.headers.get("content-type")).toBe("application/octet-stream");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''%C3%A9vil%20%22x%22.html");
});
