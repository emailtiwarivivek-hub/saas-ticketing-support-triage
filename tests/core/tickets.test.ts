import { eq } from "drizzle-orm";
import { ConflictError } from "../../src/core/errors";
import { addCustomerMessage, addNote, createTicket, replyToTicket, updateTicket } from "../../src/core/tickets";
import { member, organization, user } from "../../src/db/auth-schema";
import { systemDb } from "../../src/db/client";
import { auditEvents, contacts, messages, tickets } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { enqueue } from "../../src/worker/queue";
import { queuedJobs, resetDb } from "../helpers/db";

beforeEach(resetDb);

const t0 = new Date("2027-01-04T09:00:00Z");
const min = (n: number) => new Date(t0.getTime() + n * 60_000);
const text = (bodyText: string, isAutomated = false) => ({ bodyText, emailMessageId: null, isAutomated, attachments: [] });
const create = (orgId = "org_a") => withTenant(orgId, (tx) => createTicket(tx, orgId, {
  contactEmail: "Dana@X.com", contactName: "Dana", subject: "Export fails", message: text("secret words"), now: t0 }));
const read = (id: string) => withTenant("org_a", async (tx) => (await tx.select().from(tickets).where(eq(tickets.id, id)))[0]);
const reply = (ticketId: string, lastSeenMessageId: string, now = min(5)) => withTenant("org_a", (tx) =>
  replyToTicket(tx, "org_a", { ticketId, userId: "u1", bodyText: "secret reply", lastSeenMessageId, now }));
const u1 = { type: "user", id: "u1" } as const;

test("20 simultaneous createTicket calls get numbers 1-20 and one contact", async () => {
  await Promise.all(Array.from({ length: 20 }, () => create()));
  const rows = await withTenant("org_a", (tx) => tx.select().from(tickets).orderBy(tickets.number));
  expect(rows.map((r) => r.number)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  expect(await withTenant("org_a", (tx) => tx.select().from(contacts))).toMatchObject([{ email: "dana@x.com" }]);
});

test("each organisation starts at number 1", async () => {
  await create("org_a");
  const { ticketId } = await create("org_b");
  const [row] = await withTenant("org_b", (tx) => tx.select().from(tickets).where(eq(tickets.id, ticketId)));
  expect(row.number).toBe(1);
});

test("a reply sets first_responded_at once, moves to pending and queues send-reply", async () => {
  const { ticketId, messageId } = await create();
  const first = await reply(ticketId, messageId);
  await reply(ticketId, first, min(9));
  expect(await read(ticketId)).toMatchObject({ status: "pending", firstRespondedAt: min(5), pausedAt: min(5) });
  expect((await queuedJobs("send-reply")).map((j) => j.data.messageId)).toContain(first);
  expect(await queuedJobs("send-reply")).toHaveLength(2);
});

test("a note changes neither status nor first_responded_at, and queues nothing", async () => {
  const { ticketId } = await create();
  const before = await read(ticketId);
  const jobs = (await queuedJobs("sla-check")).length;
  await withTenant("org_a", (tx) => addNote(tx, "org_a", { ticketId, userId: "u1", bodyText: "n", now: min(1) }));
  expect(await read(ticketId)).toEqual(before);
  expect(await queuedJobs("send-reply")).toEqual([]);
  expect(await queuedJobs("sla-check")).toHaveLength(jobs);
});

test("a reply with a stale lastSeenMessageId throws ConflictError and saves nothing", async () => {
  const { ticketId, messageId } = await create();
  await withTenant("org_a", (tx) => addCustomerMessage(tx, "org_a", ticketId, "dana@x.com", text("more"), min(2)));
  await expect(reply(ticketId, messageId)).rejects.toThrow(ConflictError);
  await expect(reply(ticketId, crypto.randomUUID())).rejects.toThrow(ConflictError);
  expect(await withTenant("org_a", (tx) => tx.select().from(messages))).toHaveLength(2);
  expect(await queuedJobs("send-reply")).toEqual([]);
});

test("a colleague's note does not block a reply", async () => {
  const { ticketId, messageId } = await create();
  await withTenant("org_a", (tx) => addNote(tx, "org_a", { ticketId, userId: "u2", bodyText: "n", now: min(1) }));
  await expect(reply(ticketId, messageId)).resolves.toBeTypeOf("string");
});

test("a failed transaction leaves no queued job", async () => {
  await expect(withTenant("org_a", async (tx) => {
    await enqueue(tx, "send-reply", { orgId: "org_a", messageId: "m" });
    throw new Error("stop");
  })).rejects.toThrow("stop");
  expect(await queuedJobs("send-reply")).toEqual([]);
});

test("assigning works for a member and is rejected for anyone else", async () => {
  await systemDb.insert(user).values([{ id: "u1", name: "U", email: "u@a.com", updatedAt: t0 }, { id: "u2", name: "V", email: "v@b.com", updatedAt: t0 }]);
  await systemDb.insert(organization).values({ id: "org_a", name: "A", slug: "aaa", createdAt: t0 });
  await systemDb.insert(member).values({ id: "m1", organizationId: "org_a", userId: "u1", createdAt: t0 });
  const { ticketId } = await create();
  const assign = (assigneeId: string | null) => withTenant("org_a", (tx) => updateTicket(tx, "org_a", ticketId, { assigneeId }, u1, min(1)));
  await expect(assign("u2")).rejects.toThrow(/Assignee not found/);
  await assign("u1");
  expect((await read(ticketId)).assigneeId).toBe("u1");
  await assign(null);
  expect((await read(ticketId)).assigneeId).toBeNull();
});

test("a customer answer reopens a solved ticket; an automated one does not", async () => {
  const { ticketId } = await create();
  await withTenant("org_a", (tx) => updateTicket(tx, "org_a", ticketId, { status: "solved" }, u1, min(10)));
  expect(await read(ticketId)).toMatchObject({ status: "solved", solvedAt: min(10) });
  const answer = (automated: boolean) => withTenant("org_a", (tx) =>
    addCustomerMessage(tx, "org_a", ticketId, "dana@x.com", text("hi", automated), min(20)));
  await answer(true);
  expect(await read(ticketId)).toMatchObject({ status: "solved", solvedAt: min(10) });
  await answer(false);
  expect(await read(ticketId)).toMatchObject({ status: "open", solvedAt: null, pausedAt: null, resolutionDueAt: min(4330) });
  expect((await queuedJobs("sla-check")).at(-1)).toMatchObject({ data: { kind: "resolution" }, startAfter: min(4330) });
});

test("every operation writes one audit event with actor and changed values, without message text", async () => {
  const { ticketId, messageId } = await create();
  const r = await reply(ticketId, messageId);
  await withTenant("org_a", async (tx) => {
    await addNote(tx, "org_a", { ticketId, userId: "u1", bodyText: "secret note", now: min(6) });
    await addCustomerMessage(tx, "org_a", ticketId, "dana@x.com", text("secret answer"), min(7));
    await updateTicket(tx, "org_a", ticketId, { priority: "high" }, u1, min(8));
    await updateTicket(tx, "org_a", ticketId, { priority: "high" }, u1, min(9));
  });
  const events = await withTenant("org_a", (tx) => tx.select().from(auditEvents));
  expect(events.map((e) => e.action).sort())
    .toEqual(["message.received", "note.added", "reply.added", "ticket.created", "ticket.updated"]);
  expect(events.find((e) => e.action === "ticket.updated"))
    .toMatchObject({ actorType: "user", actorId: "u1", data: { priority: { from: "normal", to: "high" } } });
  expect(events.find((e) => e.action === "reply.added"))
    .toMatchObject({ data: { messageId: r, status: { from: "new", to: "pending" } } });
  expect(JSON.stringify(events)).not.toContain("secret");
});

test("another organisation's ticket cannot be changed", async () => {
  const { ticketId } = await create("org_b");
  await expect(withTenant("org_a", (tx) => updateTicket(tx, "org_a", ticketId, { status: "solved" }, u1, t0)))
    .rejects.toThrow(/Ticket not found/);
});
