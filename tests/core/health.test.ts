import { randomUUID } from "node:crypto";
import { findProblems } from "../../src/core/health";
import { organization } from "../../src/db/auth-schema";
import { systemDb, systemPool } from "../../src/db/client";
import { agentRuns, inboundEmails, messages, totalSpend } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { resetDb } from "../helpers/db";
import { ticketFrom } from "../helpers/tickets";

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
const beat = (at: Date, supervise = true) => systemPool.query(
  `insert into pgboss.instance (id, host, pid, version, node_version, heartbeat_seconds, supervise, schedule, migrate, persist_queue_stats, persist_warnings, heartbeat_on)
   values ($1, 'test', 1, 'x', 'x', 30, $2, true, false, false, false, $3)`, [randomUUID(), supervise, at]);
const runs = (outcome: "ok" | "unavailable", count: number, orgId = "org_a", createdAt = new Date()) => withTenant(orgId, (tx) =>
  tx.insert(agentRuns).values(Array.from({ length: count }, () => ({ orgId, step: "triage", model: "m", durationMs: 1, outcome, createdAt }))));

beforeEach(async () => {
  await resetDb();
  await systemPool.query("delete from pgboss.instance");
  await systemDb.insert(organization).values(["org_a", "org_b"].map((id) => ({ id, name: id, slug: id, createdAt: new Date() })));
  await beat(new Date());
});

test("a healthy system has no problems", async () => {
  await ticketFrom("Hello");
  await runs("ok", 20);
  expect(await findProblems()).toEqual([]);
});

test("a worker without a heartbeat for 2 minutes is down, and only a worker counts", async () => {
  await systemPool.query("delete from pgboss.instance");
  await beat(ago(3));
  await beat(new Date(), false);
  expect(await findProblems()).toEqual(["worker-down"]);
});

test("a job that is due for over 5 minutes is reported, one planned for later is not", async () => {
  const add = (at: Date) => systemPool.query("insert into pgboss.job (name, start_after) values ('run-agent', $1)", [at]);
  await add(ago(-60));
  await add(ago(4));
  expect(await findProblems()).toEqual([]);
  await add(ago(6));
  expect(await findProblems()).toEqual(["jobs-waiting"]);
});

test("an inbound email that was not read is reported, in any organisation", async () => {
  await withTenant("org_b", (tx) => tx.insert(inboundEmails).values({ orgId: "org_b", providerMessageId: "1", error: "Could not read: From", createdAt: ago(6) }));
  expect(await findProblems()).toEqual(["inbound-email"]);
});

test("a reply that may not have been sent is reported", async () => {
  const { ticketId } = await ticketFrom("Hello");
  await withTenant("org_a", (tx) => tx.insert(messages).values({ orgId: "org_a", ticketId, kind: "reply", bodyText: "Hi", delivery: "unknown" }));
  expect(await findProblems()).toEqual(["replies-unknown"]);
});

test("model failures are reported above 10% of the last hour's calls, added up over organisations", async () => {
  await runs("unavailable", 5);
  await runs("unavailable", 50, "org_a", ago(61));
  expect(await findProblems()).toEqual([]);
  await runs("ok", 45, "org_b");
  expect(await findProblems()).toEqual([]);
  await runs("unavailable", 1);
  expect(await findProblems()).toEqual(["model-failures"]);
});

test("the total AI limit is reported from 80%, this month only", async () => {
  const add = (month: string, usd: string) => withTenant("org_a", (tx) => tx.insert(totalSpend).values({ month, usd })
    .onConflictDoUpdate({ target: totalSpend.month, set: { usd } }));
  const month = new Date().toISOString().slice(0, 7);
  await add("2020-01", "100");
  await add(month, "79");
  expect(await findProblems()).toEqual([]);
  await add(month, "80");
  expect(await findProblems()).toEqual(["ai-limit"]);
});
