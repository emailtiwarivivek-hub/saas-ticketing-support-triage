import { eq } from "drizzle-orm";
import { createTicket, replyToTicket, updateTicket } from "../../src/core/tickets";
import { auditEvents, tickets } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { checkSla } from "../../src/worker/sla-check";
import { queuedJobs, resetDb } from "../helpers/db";

beforeEach(resetDb);

const orgId = "org_a";
const t0 = new Date("2027-01-04T09:00:00Z");
const min = (n: number) => new Date(t0.getTime() + n * 60_000);
const create = () => withTenant(orgId, (tx) => createTicket(tx, orgId, {
  contactEmail: "dana@x.com", contactName: "Dana", subject: "s", now: t0,
  message: { bodyText: "b", emailMessageId: null, isAutomated: false, attachments: [] } }));
const change = (ticketId: string, c: Parameters<typeof updateTicket>[3], now: Date) =>
  withTenant(orgId, (tx) => updateTicket(tx, orgId, ticketId, c, { type: "user", id: "u" }, now));
const read = (id: string) => withTenant(orgId, async (tx) => (await tx.select().from(tickets).where(eq(tickets.id, id)))[0]);
const breaches = () => withTenant(orgId, (tx) => tx.select().from(auditEvents).where(eq(auditEvents.action, "sla.breached")));

test("checkSla marks and audits a breach once", async () => {
  const { ticketId } = await create();
  for (const at of [480, 490]) await checkSla({ orgId, ticketId, kind: "first_response" }, min(at));
  expect(await read(ticketId)).toMatchObject({ firstResponseBreachedAt: min(480), resolutionBreachedAt: null });
  expect(await breaches()).toHaveLength(1);
});

test("checkSla does nothing if already responded, solved or paused", async () => {
  const a = await create(), b = await create(), c = await create();
  await withTenant(orgId, (tx) => replyToTicket(tx, orgId, {
    ticketId: a.ticketId, userId: "u", bodyText: "r", lastSeenMessageId: a.messageId, now: min(1) }));
  await change(b.ticketId, { status: "solved" }, min(1));
  await change(c.ticketId, { status: "pending" }, min(1));
  for (const { ticketId } of [a, b, c])
    for (const kind of ["first_response", "resolution"] as const) await checkSla({ orgId, ticketId, kind }, min(99999));
  expect(await breaches()).toEqual([]);
});

test("checkSla queues itself again if the due time moved later", async () => {
  const { ticketId } = await create();
  const job = { orgId, ticketId, kind: "first_response" as const };
  const before = (await queuedJobs("sla-check")).length;
  await checkSla(job, min(100));
  const after = await queuedJobs("sla-check");
  expect(after).toHaveLength(before + 1);
  expect(after.filter((j) => j.data.kind === "first_response").at(-1)).toEqual({ data: job, startAfter: min(480) });
  expect(await breaches()).toEqual([]);
});

test("a deleted or unknown ticket is ignored", async () => {
  await checkSla({ orgId, ticketId: crypto.randomUUID(), kind: "resolution" }, t0);
});
