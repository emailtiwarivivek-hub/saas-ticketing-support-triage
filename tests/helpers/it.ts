import { and, eq } from "drizzle-orm";
import { runAgent } from "../../src/agent/pipeline";
import { findEmployee, importEmployees, saveSystem } from "../../src/core/directory";
import { linkToken } from "../../src/core/links";
import { setMode } from "../../src/core/autonomy";
import { setPack } from "../../src/core/pack";
import { member as memberTable, organization, user } from "../../src/db/auth-schema";
import { systemDb, systemPool } from "../../src/db/client";
import { accessRequests, approvals, confirmations, messages, systems } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import type { OutgoingEmail } from "../../src/email/mailer";
import { sendAccessMail } from "../../src/worker/access";
import { queuedJobs } from "./db";
import { FakeModelClient, json, triaged } from "./model";
import { ticketFrom } from "./tickets";

export const STAFF = `email,name,department,manager_email
eve@acme.test,Eve,Sales,max@acme.test
max@acme.test,Max,Sales,ceo@acme.test
ola@acme.test,Ola,Finance,ceo@acme.test
zoe@acme.test,Zoe,IT,ceo@acme.test
ceo@acme.test,Cleo,,`;
export const member = { userId: "u1", orgId: "org_a", role: "admin" as const };

/** Gives org_a a name, an address and an admin, for what needs more than ticket data. */
export async function orgRow() {
  await systemDb.insert(organization).values({ id: "org_a", name: "Acme IT", slug: "acme-it", createdAt: new Date() });
  await systemDb.insert(user).values({ id: "u1", name: "Zoe", email: "zoe@acme.test", emailVerified: true });
  await systemDb.insert(memberTable).values({ id: "m1", organizationId: "org_a", userId: "u1", role: "admin", createdAt: new Date() });
}

/** An IT team whose access requests are handled, with one standard and one sensitive system. */
export async function setUpIt(orgId = "org_a", csv = STAFF) {
  await withTenant(orgId, async (tx) => {
    await setPack(tx, orgId, "u1", "internal-it");
    for (const type of ["how_to", "access_request", "login_locked"]) await setMode(tx, orgId, "u1", type, "approve");
    expect(await importEmployees(tx, orgId, "u1", csv, true)).toMatchObject({ saved: true });
    await saveSystem(tx, orgId, "u1", { name: "Wiki", owner: "", sensitivity: "standard", accessLevels: ["Read", "Edit"] });
    await saveSystem(tx, orgId, "u1", { name: "Payroll", owner: "ola@acme.test", sensitivity: "sensitive", accessLevels: ["Read", "Admin"] });
  });
}
export const employee = (email: string) => withTenant("org_a", async (tx) => (await findEmployee(tx, "org_a", email))!);
export const systemId = async (name: string) => (await withTenant("org_a", (tx) => tx.select().from(systems).where(eq(systems.name, name))))[0].id;

export const wants = (change = {}) => json({ system: "Wiki", level: "Edit", reason: "I write the sales pages", temporary: false, endDate: "", ...change });
/** An email that asks for access, read by the agent. */
export async function askFor(change = {}, o: { email?: string; text?: string } = {}) {
  const ticket = await ticketFrom(o.text ?? "Please give me edit access to the wiki. I write the sales pages.", { email: o.email ?? "eve@acme.test", name: "Eve" });
  const model = new FakeModelClient([json(triaged({ type: "access_request" })), wants(change)]);
  await runAgent(ticket, model);
  return { ...ticket, model };
}
export const request = async (ticketId: string) => (await withTenant("org_a", (tx) => tx.select().from(accessRequests).where(eq(accessRequests.ticketId, ticketId)))).at(0);
export const approvalsFor = async (ticketId: string) => {
  const r = await request(ticketId);
  return r ? withTenant("org_a", (tx) => tx.select().from(approvals).where(eq(approvals.accessRequestId, r.id)).orderBy(approvals.role)) : [];
};
/** The newest link we sent to confirm something. */
export const confirmToken = async (ticketId: string) => {
  const rows = await withTenant("org_a", (tx) => tx.select().from(confirmations).where(eq(confirmations.ticketId, ticketId)).orderBy(confirmations.createdAt));
  return linkToken("confirm", rows.at(-1)!.id);
};
export const notices = async (ticketId: string) => (await withTenant("org_a", (tx) => tx.select({ text: messages.bodyText }).from(messages)
  .where(and(eq(messages.ticketId, ticketId), eq(messages.isAutomated, true), eq(messages.kind, "reply"))).orderBy(messages.seq))).map((m) => m.text);

/** Sends every waiting access email, and returns them. */
export async function accessMails(now = new Date()): Promise<OutgoingEmail[]> {
  const sent: OutgoingEmail[] = [];
  for (const { data } of await queuedJobs("access-mail")) await sendAccessMail(data, { send: async (m) => { sent.push(m); } }, now);
  await systemPool.query("delete from pgboss.job where name = 'access-mail'");
  return sent;
}
