import { appPool, systemPool } from "../../src/db/client";
import { contacts, tickets } from "../../src/db/schema";
import { withTenant, type Tx } from "../../src/db/tenant";
import { resetDb } from "../helpers/db";

beforeEach(resetDb);

const insertContact = (tx: Tx, orgId: string) =>
  tx.insert(contacts).values({ orgId, email: "a@x.com", name: "A" }).returning();

test("an organisation sees only its own rows", async () => {
  await withTenant("org_a", (tx) => insertContact(tx, "org_a"));
  expect(await withTenant("org_a", (tx) => tx.select().from(contacts))).toHaveLength(1);
  expect(await withTenant("org_b", (tx) => tx.select().from(contacts))).toEqual([]);
});

test("writing a row for another organisation is rejected", async () => {
  await expect(withTenant("org_a", (tx) => insertContact(tx, "org_b")))
    .rejects.toMatchObject({ cause: { message: expect.stringMatching(/row-level security/) } });
});

test("a ticket cannot point at another organisation's contact", async () => {
  const [contact] = await withTenant("org_a", (tx) => insertContact(tx, "org_a"));
  const now = new Date();
  await expect(withTenant("org_b", (tx) => tx.insert(tickets).values({
    orgId: "org_b", number: 1, subject: "s", status: "new", priority: "normal", contactId: contact.id,
    replyToken: "t", firstResponseDueAt: now, resolutionDueAt: now,
  }))).rejects.toMatchObject({ cause: { message: expect.stringMatching(/foreign key/) } });
});

test("an empty organisation is refused", async () => {
  await expect(withTenant("", async () => 1)).rejects.toThrow(/needs an organisation/);
});

test("without a tenant, no rows are visible", async () => {
  await withTenant("org_a", (tx) => insertContact(tx, "org_a"));
  expect((await appPool.query("select * from app.contacts")).rows).toEqual([]);
});

test("tenant does not leak to the next use of a pooled connection", async () => {
  await withTenant("org_a", (tx) => insertContact(tx, "org_a"));
  const rows = await Promise.all(
    Array.from({ length: 20 }, () => appPool.query("select * from app.contacts")));
  expect(rows.every((r) => r.rows.length === 0)).toBe(true);
});

test("every app table has RLS enabled and forced", async () => {
  const { rows } = await appPool.query(`select relname from pg_class
    where relnamespace = 'app'::regnamespace and relkind = 'r'
    and not (relrowsecurity and relforcerowsecurity)`);
  expect(rows).toEqual([]);
});

test("audit events cannot be changed or deleted", async () => {
  await expect(appPool.query("update app.audit_events set action = 'x'")).rejects.toThrow(/permission denied/);
  await expect(appPool.query("delete from app.audit_events")).rejects.toThrow(/permission denied/);
});

test("the app role cannot read login data", async () => {
  await expect(appPool.query('select * from auth."user"')).rejects.toThrow(/permission denied/);
});

test("the login role reads login data but not tickets", async () => {
  expect((await systemPool.query('select * from auth."user"')).rows).toEqual([]);
  await expect(systemPool.query("select * from app.contacts")).rejects.toThrow(/permission denied/);
});
