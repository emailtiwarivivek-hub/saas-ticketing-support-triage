import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { organization } from "../db/auth-schema";
import { systemDb } from "../db/client";
import { contacts, dataSettings, formSubmissions, inboundEmails, messages, tickets } from "../db/schema";
import { withTenant, type Tx } from "../db/tenant";
import { audit } from "./audit";
import { eraseTickets } from "./erase";

export const RETENTION_MONTHS = [6, 12, 24, 36] as const;
const DEFAULT_MONTHS = 24, BATCH = 200;

export async function getRetention(tx: Tx, orgId: string): Promise<number> {
  const [row] = await tx.select().from(dataSettings).where(eq(dataSettings.orgId, orgId));
  return row?.retentionMonths ?? DEFAULT_MONTHS;
}

export async function setRetention(tx: Tx, orgId: string, userId: string, retentionMonths: number): Promise<void> {
  const from = await getRetention(tx, orgId);
  await tx.insert(dataSettings).values({ orgId, retentionMonths }).onConflictDoUpdate({ target: dataSettings.orgId, set: { retentionMonths } });
  await audit(tx, orgId, null, { type: "user", id: userId }, "retention.changed", { from, to: retentionMonths });
}

/** Erases tickets that were solved longer ago than the chosen period, and customers who have no other ticket. */
export async function applyRetention(orgId: string, now: Date): Promise<void> {
  const mine = { orgId, system: { type: "system" as const, id: null } };
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - await withTenant(orgId, (tx) => getRetention(tx, orgId)));
  for (let found = BATCH; found === BATCH;) {
    found = await withTenant(orgId, async (tx) => {
      const old = await tx.select({ id: tickets.id }).from(tickets).where(and(eq(tickets.orgId, orgId), isNull(tickets.erasedAt),
        eq(tickets.status, "solved"), lt(tickets.solvedAt, cutoff))).orderBy(tickets.id).limit(BATCH).for("update");
      await eraseTickets(tx, orgId, old.map((t) => t.id));
      if (old.length) await audit(tx, orgId, null, mine.system, "retention.applied", { tickets: old.length });
      return old.length;
    });
  }
  await withTenant(orgId, async (tx) => {
    await tx.update(contacts).set({ email: sql`'erased-' || ${contacts.id}`, name: "Erased", accountId: null }).where(and(
      eq(contacts.orgId, orgId), lt(contacts.createdAt, cutoff), sql`${contacts.email} not like 'erased-%'`,
      sql`not exists (select 1 from ${tickets} t where t.org_id = ${contacts.orgId} and t.contact_id = ${contacts.id} and t.erased_at is null)`,
      sql`not exists (select 1 from ${messages} m join ${tickets} t on t.org_id = m.org_id and t.id = m.ticket_id
        where m.org_id = ${contacts.orgId} and m.contact_id = ${contacts.id} and t.erased_at is null)`));
    await tx.delete(inboundEmails).where(and(eq(inboundEmails.orgId, orgId), lt(inboundEmails.createdAt, cutoff)));
    await tx.delete(formSubmissions).where(and(eq(formSubmissions.orgId, orgId), lt(formSubmissions.createdAt, new Date(now.getTime() - 3_600_000))));
  });
}

export async function applyRetentionToAll(now: Date): Promise<void> {
  let failed = 0;
  for (const { id } of await systemDb.select({ id: organization.id }).from(organization))
    await applyRetention(id, now).catch((e) => { failed++; console.error("retention failed", { orgId: id, error: e instanceof Error ? e.name : "unknown" }); });
  if (failed) throw new Error("RetentionIncomplete");
}
