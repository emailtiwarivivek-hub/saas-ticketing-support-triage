import { eq } from "drizzle-orm";
import { eraseContact } from "../../src/core/erase";
import { replyToTicket } from "../../src/core/tickets";
import { afterRestore } from "../../src/db/after-restore";
import { organization } from "../../src/db/auth-schema";
import { systemDb } from "../../src/db/client";
import { actionProposals, contacts, drafts, messages } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { earn } from "../helpers/autonomy";
import { resetDb } from "../helpers/db";
import { ticketFrom } from "../helpers/tickets";

// The same database plays both parts. e2e/drill.ts does it with a real backup.
const old = { app: process.env.APP_DATABASE_URL!, system: process.env.SYSTEM_DATABASE_URL! };
beforeEach(async () => {
  await resetDb();
  for (const id of ["org_a", "org_b"]) await systemDb.insert(organization).values({ id, slug: id, name: id, createdAt: new Date() });
});

test("work that was waiting is not simply done again", async () => {
  await earn("org_b", 1);
  const { ticketId, messageId } = await ticketFrom("x", { orgId: "org_b" });
  await withTenant("org_b", async (tx) => {
    await replyToTicket(tx, "org_b", { ticketId, userId: "u", bodyText: "Try this", lastSeenMessageId: messageId, now: new Date() });
    await tx.update(drafts).set({ status: "ready", autoSendAt: new Date() });
    await tx.insert(actionProposals).values((["approved", "proposed"] as const).map((status) => (
      { orgId: "org_b", ticketId, action: "create_issue", params: {}, paramsHash: "h", reason: "r", candidates: [], status })));
  });
  expect(await afterRestore()).toEqual({ replies: 1, automaticReplies: 1, changes: 1, customersErased: 0, organisationsErased: 0 });
  await withTenant("org_b", async (tx) => {
    expect((await tx.select().from(messages).where(eq(messages.kind, "reply")))[0].delivery).toBe("unknown");
    expect((await tx.select().from(drafts))[0].autoSendAt).toBeNull();
    expect((await tx.select().from(actionProposals)).map((p) => p.status).sort()).toEqual(["proposed", "running"]);
  });
});

test("only people whose erasure is on record are erased again", async () => {
  await ticketFrom("x");
  await ticketFrom("y", { email: "kim@x.com" });
  const all = () => withTenant("org_a", (tx) => tx.select().from(contacts));
  expect((await afterRestore(old)).customersErased).toBe(0);
  const dana = (await all()).find((c) => c.email === "dana@x.com")!;
  await eraseContact("org_a", dana.id, { type: "user", id: "u" });
  // The backup still has them.
  await withTenant("org_a", (tx) => tx.update(contacts).set({ email: dana.email, name: dana.name }).where(eq(contacts.id, dana.id)));
  expect((await afterRestore(old)).customersErased).toBe(1);
  expect((await all()).map((c) => c.email).sort()).toEqual([`erased-${dana.id}`, "kim@x.com"]);
  expect((await afterRestore(old)).customersErased).toBe(0);
});
