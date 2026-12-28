import { getSpend, reserve, setLimit, settle } from "../../src/core/budget";
import { agentRuns, spendReservations, totalSpend } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { alertBudget } from "../../src/worker/budget-alert";
import { createOrg, joinOrg, signedInUser } from "../helpers/auth";
import { queuedJobs, resetDb } from "../helpers/db";
import { ticketFrom } from "../helpers/tickets";

beforeEach(resetDb);

const spend = (usd: number, o: { ticketId?: string; createdAt?: Date } = {}) => withTenant("org_a", (tx) =>
  tx.insert(agentRuns).values({ orgId: "org_a", step: "triage", model: "m", durationMs: 1, outcome: "ok", costUsd: String(usd), ...o }));
const limit = (usd: number) => withTenant("org_a", (tx) => setLimit(tx, "org_a", "user_1", usd));
const warnings = async () => (await queuedJobs("budget-alert")).map((j) => j.data.percent).sort((a, b) => a - b);

test("20 parallel calls near the cap never pass it", async () => {
  await limit(10);
  await spend(9);
  const ids = await Promise.all(Array.from({ length: 20 }, () => reserve("org_a", null, 0.3)));
  expect(ids.filter(Boolean)).toHaveLength(3);
});

test("a cheaper call than reserved leaves room for the next one", async () => {
  await limit(1);
  const id = await reserve("org_a", null, 0.9);
  expect(await reserve("org_a", null, 0.9)).toBeNull();
  await withTenant("org_a", (tx) => settle(tx, "org_a", id!, 0.05));
  await spend(0.05);
  expect(await reserve("org_a", null, 0.9)).not.toBeNull();
});

test("a crashed call's reservation is released after 15 minutes", async () => {
  await limit(1);
  const reserved = (minutes: number) => withTenant("org_a", (tx) => tx.insert(spendReservations)
    .values({ orgId: "org_a", usd: "0.9", createdAt: new Date(Date.now() - minutes * 60_000) }));
  await reserved(14);
  expect(await reserve("org_a", null, 0.5)).toBeNull();
  await withTenant("org_a", (tx) => tx.delete(spendReservations));
  await reserved(16);
  expect(await reserve("org_a", null, 0.5)).not.toBeNull();
});

test("only this month and this organisation count", async () => {
  await limit(1);
  await spend(5, { createdAt: new Date(Date.now() - 32 * 86_400_000) });
  expect(await reserve("org_a", null, 0.5)).not.toBeNull();
  expect(await reserve("org_b", null, 0.5)).not.toBeNull();
  expect(await withTenant("org_a", (tx) => getSpend(tx, "org_a"))).toEqual({ limitUsd: 1, spentUsd: 0 });
});

test("one ticket cannot spend more than $1", async () => {
  const { ticketId } = await ticketFrom("Hello");
  await spend(0.7, { ticketId });
  expect(await reserve("org_a", ticketId, 0.2)).not.toBeNull();
  expect(await reserve("org_a", ticketId, 0.2)).toBeNull();
  expect(await reserve("org_a", null, 0.2)).not.toBeNull();
  expect(await warnings()).toEqual([]);
});

test("admins are told at 80% and 100%, once each, and again for a new limit", async () => {
  await limit(10);
  await spend(7.9);
  await reserve("org_a", null, 0.1);
  expect(await warnings()).toEqual([]);
  await spend(0.2);
  await reserve("org_a", null, 0.1);
  await reserve("org_a", null, 0.1);
  expect(await warnings()).toEqual([80]);
  await spend(1.9);
  await reserve("org_a", null, 0.1);
  await reserve("org_a", null, 0.1);
  expect(await warnings()).toEqual([80, 100]);
  await limit(12);
  await reserve("org_a", null, 0.1);
  expect(await warnings()).toEqual([80, 80, 100]);
});

test("calls in progress can block a call but do not say the limit is reached", async () => {
  await limit(1);
  await reserve("org_a", null, 0.9);
  expect(await reserve("org_a", null, 0.9)).toBeNull();
  expect(await warnings()).toEqual([]);
});

test("the warning goes to admins only", async () => {
  const owner = await signedInUser("owner@x.com");
  const org = await createOrg(owner, "acme");
  await joinOrg(owner, org.id, "member@x.com", "member");
  const send = vi.fn(async () => {});
  await alertBudget({ orgId: org.id, percent: 100 }, { send });
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: "owner@x.com", text: expect.stringContaining("$25") }));
});

const month = new Date().toISOString().slice(0, 7);
const setTotal = (usd: number) => withTenant("org_a", (tx) => tx.insert(totalSpend).values({ month, usd: String(usd) })
  .onConflictDoUpdate({ target: totalSpend.month, set: { usd: String(usd) } }));
const total = async () => Number((await withTenant("org_a", (tx) => tx.select().from(totalSpend)))[0].usd);

test("20 organisations at once never pass the total limit", async () => {
  await setTotal(99);
  const ids = await Promise.all(Array.from({ length: 20 }, (_, i) => reserve(`org_${i}`, null, 0.3)));
  expect(ids.filter(Boolean)).toHaveLength(3);
  expect(await total()).toBeCloseTo(99.9);
});

test("the total keeps the real cost of a call, and nothing of a refused or crashed one", async () => {
  const id = await reserve("org_a", null, 0.9);
  expect(await total()).toBeCloseTo(0.9);
  await withTenant("org_a", (tx) => settle(tx, "org_a", id!, 0.05));
  expect(await total()).toBeCloseTo(0.05);
  await limit(1);
  await reserve("org_a", null, 0.9);
  expect(await reserve("org_a", null, 0.9)).toBeNull();
  expect(await total()).toBeCloseTo(0.95);
  await withTenant("org_a", (tx) => tx.delete(spendReservations));
  await setTotal(0.9);
  // Just after a month starts, this belongs to the month before.
  const createdAt = new Date(Date.now() - 16 * 60_000);
  await withTenant("org_a", (tx) => tx.insert(spendReservations).values({ orgId: "org_a", usd: "0.9", createdAt }));
  await reserve("org_a", null, 0.2);
  expect(await total()).toBeCloseTo(createdAt.toISOString().startsWith(month) ? 0.2 : 1.1);
});
