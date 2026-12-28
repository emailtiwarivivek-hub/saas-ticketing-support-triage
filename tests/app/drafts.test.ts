import { sendReplyAction, discardDraftAction, updateTicketAction } from "../../src/app/(app)/tickets/[number]/actions";
import { runAgent } from "../../src/agent/pipeline";
import { AI_NOTICE } from "../../src/core/ai-notice";
import { setMode } from "../../src/core/autonomy";
import { editRatio } from "../../src/core/edit-ratio";
import { getTicket } from "../../src/core/queries";
import { drafts, messages, triageResults } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { createOrg, signedInUser } from "../helpers/auth";
import { resetDb } from "../helpers/db";
import { FakeModelClient, json, text, triaged } from "../helpers/model";
import { ticketFrom } from "../helpers/tickets";

const request = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => request.headers }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${to}`); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

async function signIn(slug: string) {
  const user = await signedInUser(`owner@${slug}.com`);
  const org = await createOrg(user, slug);
  request.headers = user.headers;
  return org.id;
}
async function drafted(orgId: string, body = "Exports stop at 50,000 rows.", supported = true) {
  const job = await ticketFrom("Question", { orgId });
  await runAgent(job, new FakeModelClient([json(triaged()), text(body), json({ claims: [{ text: body, supported, reason: "No source." }] })]));
  const [draft] = await withTenant(orgId, (tx) => tx.select().from(drafts));
  return { ...job, draft };
}
const draftsOf = (orgId: string) => withTenant(orgId, (tx) => tx.select().from(drafts));
beforeEach(resetDb);

test("editRatio is 0 for unchanged text and 1 for a full rewrite; whitespace is ignored", () => {
  expect(editRatio("Hello there", " Hello\n\nthere ")).toBe(0);
  expect(editRatio("abcd", "wxyz")).toBe(1);
  expect(editRatio("kitten", "sitting")).toBeCloseTo(3 / 7);
  expect([editRatio("", ""), editRatio("", "a"), editRatio("a", "")]).toEqual([0, 1, 1]);
  expect(editRatio("x".repeat(40_000), "y".repeat(50_000))).toBe(1);
});

test("sending a draft records how much it was changed, and tells the customer AI helped", async () => {
  const orgId = await signIn("acme");
  const { ticketId, messageId, draft } = await drafted(orgId);
  const send = { ticketId, lastSeenMessageId: messageId, draftId: draft.id, aiNotice: true };
  expect(await sendReplyAction({ ...send, bodyText: "Exports stop at 60,000 rows." })).toEqual({});
  const reply = (await withTenant(orgId, (tx) => tx.select().from(messages))).find((m) => m.kind === "reply")!;
  expect(reply.bodyText).toBe(`Exports stop at 60,000 rows.\n\n${AI_NOTICE}`);
  expect(await draftsOf(orgId)).toEqual([expect.objectContaining({ status: "used", sentMessageId: reply.id, editRatio: expect.closeTo(1 / 24, 5) })]);
});

test("the notice can be left out, and a reply of one's own never has it", async () => {
  const orgId = await signIn("acme");
  const a = await drafted(orgId);
  await sendReplyAction({ ticketId: a.ticketId, lastSeenMessageId: a.messageId, draftId: a.draft.id, aiNotice: false, bodyText: "one" });
  const b = await ticketFrom("Other", { orgId });
  await sendReplyAction({ ticketId: b.ticketId, lastSeenMessageId: b.messageId, aiNotice: true, bodyText: "two" });
  const sent = (await withTenant(orgId, (tx) => tx.select().from(messages))).filter((m) => m.kind === "reply");
  expect(sent.map((m) => m.bodyText).sort()).toEqual(["one", "two"]);
});

test("writing one's own reply closes the draft unused", async () => {
  const orgId = await signIn("acme");
  const { ticketId, messageId } = await drafted(orgId);
  await sendReplyAction({ ticketId, lastSeenMessageId: messageId, bodyText: "mine" });
  expect(await draftsOf(orgId)).toMatchObject([{ status: "superseded", editRatio: null }]);
});

test("a blocked draft shows its unsupported claim", async () => {
  const orgId = await signIn("acme");
  await drafted(orgId, "Refunds take a day.", false);
  await withTenant(orgId, (tx) => setMode(tx, orgId, "u", "how_to", "approve"));
  const ticket = await withTenant(orgId, (tx) => getTicket(tx, orgId, 1));
  expect(ticket?.draft).toMatchObject({ status: "blocked", checks: { claims: [{ text: "Refunds take a day.", supported: false }] } });
});

test("discarding works once, and not for another organisation", async () => {
  const theirs = await signIn("other");
  const { draft } = await drafted(theirs);
  const other = request.headers;
  await signIn("acme");
  expect((await discardDraftAction({ draftId: draft.id })).error).toMatch(/no longer open/);
  request.headers = other;
  expect(await discardDraftAction({ draftId: draft.id })).toEqual({});
  expect((await discardDraftAction({ draftId: draft.id })).error).toMatch(/no longer open/);
  expect(await draftsOf(theirs)).toMatchObject([{ status: "discarded" }]);
});

test("correcting a ticket type stores the correction for evaluation; made-up types are refused", async () => {
  const orgId = await signIn("acme");
  const { ticketId } = await drafted(orgId);
  expect((await updateTicketAction({ ticketId, type: "made_up" })).error).toBeDefined();
  expect(await updateTicketAction({ ticketId, type: "bug" })).toEqual({});
  expect(await withTenant(orgId, (tx) => tx.select().from(triageResults)))
    .toMatchObject([{ result: { type: "how_to" }, correctedType: "bug", correctedBy: expect.any(String) }]);
});
