import * as actions from "../../src/app/(app)/tickets/[number]/actions";
import { GET } from "../../src/app/api/attachments/[id]/route";
import { addCustomerMessage, createTicket } from "../../src/core/tickets";
import { attachments, messages } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { createOrg, signedInUser } from "../helpers/auth";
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
  expect(Object.keys(actions)).toHaveLength(9);
  for (const action of Object.values(actions))
    await expect((action as (i: unknown) => Promise<unknown>)({})).rejects.toThrow("redirect /sign-in");
  await expect(download(crypto.randomUUID())).rejects.toThrow("redirect /sign-in");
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
