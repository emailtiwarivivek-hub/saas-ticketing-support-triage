import { and, count, eq, gt, lte } from "drizzle-orm";
import { auditEvents, tickets } from "../db/schema";
import type { Tx } from "../db/tenant";
import type { Pack } from "../packs/types";
import { enqueue } from "../worker/queue";
import { audit } from "./audit";

const DAY = 86_400_000, BEFORE_DAYS = 14, AT_LEAST = 20, TIMES = 3;

/** Many more tickets of one type than usual often have one cause, such as a carrier that stopped. Admins hear about it once a day at most. */
export async function checkSpike(tx: Tx, orgId: string, pack: Pack, type: string | undefined, now: Date): Promise<void> {
  if (!type || !pack.spikes?.includes(type)) return;
  const since = new Date(now.getTime() - DAY), ofType = and(eq(tickets.orgId, orgId), eq(tickets.type, type));
  const [{ n }] = await tx.select({ n: count() }).from(tickets).where(and(ofType, gt(tickets.createdAt, since)));
  if (n < AT_LEAST) return;
  const [{ before }] = await tx.select({ before: count() }).from(tickets).where(and(ofType, lte(tickets.createdAt, since), gt(tickets.createdAt, new Date(since.getTime() - BEFORE_DAYS * DAY))));
  if (n < (before / BEFORE_DAYS) * TIMES) return;
  const told = await tx.select({ data: auditEvents.data }).from(auditEvents)
    .where(and(eq(auditEvents.orgId, orgId), eq(auditEvents.action, "spike.found"), gt(auditEvents.createdAt, since)));
  if (told.some((t) => (t.data as { type?: string }).type === type)) return;
  await audit(tx, orgId, null, { type: "system", id: null }, "spike.found", { type, tickets: n });
  await enqueue(tx, "spike-alert", { orgId, type, tickets: n });
}
