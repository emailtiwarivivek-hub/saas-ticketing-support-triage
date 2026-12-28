import { eq } from "drizzle-orm";
import { dueText } from "../../src/core/due";
import { getTicket, listTickets } from "../../src/core/queries";
import { createTicket, updateTicket } from "../../src/core/tickets";
import { tickets } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { resetDb } from "../helpers/db";

beforeEach(resetDb);
const t0 = new Date("2027-01-04T09:00:00Z");
const min = (n: number) => new Date(t0.getTime() + n * 60_000);
const create = (now = t0, orgId = "org_a") => withTenant(orgId, (tx) => createTicket(tx, orgId, {
  contactEmail: "dana@x.com", contactName: "Dana", subject: "s", now,
  message: { bodyText: "b", emailMessageId: null, isAutomated: false, attachments: [{ filename: "a.txt", contentType: "text/plain", content: Buffer.from("hi") }] } }));
const list = (f: Partial<Parameters<typeof listTickets>[2]> = {}) =>
  withTenant("org_a", (tx) => listTickets(tx, "org_a", { view: "all", userId: "u1", ...f }));
const numbers = async (f?: Parameters<typeof list>[0]) => (await list(f)).items.map((t) => t.number);

test("opening another organisation's ticket number returns nothing", async () => {
  await create(t0, "org_b");
  expect(await withTenant("org_a", (tx) => getTicket(tx, "org_a", 1))).toBeNull();
  const mine = await withTenant("org_b", (tx) => getTicket(tx, "org_b", 1));
  expect(mine?.messages).toMatchObject([{ kind: "inbound", contactName: "Dana", attachments: [{ filename: "a.txt", sizeBytes: 2 }] }]);
});

test("mine / unassigned / all return the right tickets, soonest due first", async () => {
  await create(min(30)); // 1
  const second = await create(min(10)); // 2
  const third = await create(min(0)); // 3
  await create(min(20)); // 4
  await withTenant("org_a", async (tx) => {
    await tx.update(tickets).set({ assigneeId: "u1" }).where(eq(tickets.id, second.ticketId));
    await updateTicket(tx, "org_a", third.ticketId, { status: "solved" }, { type: "user", id: "u1" }, min(40));
  });
  expect(await numbers()).toEqual([2, 4, 1, 3]);
  expect(await numbers({ view: "mine" })).toEqual([2]);
  expect(await numbers({ view: "unassigned" })).toEqual([4, 1, 3]);
  expect(await numbers({ status: "solved" })).toEqual([3]);
  expect((await list({ status: "solved" })).items[0].dueAt).toBeNull();
});

test("pages neither skip nor repeat tickets, also when due times are equal or stopped", async () => {
  await withTenant("org_a", async (tx) => {
    for (let i = 0; i < 120; i++) await createTicket(tx, "org_a", { contactEmail: "d@x.com", contactName: "D", subject: "s",
      message: { bodyText: "b", emailMessageId: null, isAutomated: false, attachments: [] }, now: min(i % 3) });
    await tx.update(tickets).set({ pausedAt: t0 }).where(eq(tickets.firstResponseDueAt, min(481)));
  });
  const seen: number[] = [];
  let cursor: string | undefined;
  do {
    const page = await list({ cursor });
    seen.push(...page.items.map((t) => t.number));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  expect(seen).toHaveLength(120);
  expect(new Set(seen).size).toBe(120);
  expect((await list({ cursor: "'; drop table x" })).items).toHaveLength(50);
});

test("due text", () => {
  expect(dueText("Reply", min(125), t0)).toBe("Reply due in 2h");
  expect(dueText("Reply", min(-61), t0)).toBe("Reply overdue 1h");
  expect(dueText("Resolution", min(4320), t0)).toBe("Resolution due in 3d");
  expect(dueText("Reply", null, t0)).toBe("");
});
