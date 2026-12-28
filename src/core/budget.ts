import { and, eq, lt, sql } from "drizzle-orm";
import { agentRuns, budgets, spendReservations, totalSpend } from "../db/schema";
import { withTenant, type Tx } from "../db/tenant";
import { env } from "../env";
import { enqueue } from "../worker/queue";
import { audit } from "./audit";

const DEFAULT_LIMIT_USD = 25;
/** Whoever runs this service pays the model's bill, so an organisation cannot choose more than this. */
export const MAX_LIMIT_USD = 500;
const TICKET_LIMIT_USD = 1;
/** Longer than any call can take. After this, the call must have crashed. */
const RESERVED_FOR = sql`interval '15 minutes'`;
const THIS_MONTH = sql`date_trunc('month', now() at time zone 'UTC') at time zone 'UTC'`;

/** Holds money for one model call, or returns null if a limit would be passed. Give the ID to `settle` with the real cost. */
export async function reserve(orgId: string, ticketId: string | null, maxUsd: number): Promise<string | null> {
  return withTenant(orgId, async (tx) => {
    await tx.insert(budgets).values({ orgId, monthlyLimitUsd: String(DEFAULT_LIMIT_USD) }).onConflictDoNothing();
    // Locked, so calls that start together are counted one after the other.
    const [budget] = await tx.select().from(budgets).where(eq(budgets.orgId, orgId)).for("update");
    const crashed = await tx.delete(spendReservations)
      .where(and(eq(spendReservations.orgId, orgId), lt(spendReservations.createdAt, sql`now() - ${RESERVED_FOR}`))).returning();

    const { rows: [used] } = await tx.execute<{ month: string; spent: number; reserved: number; ticket: number }>(sql`select
      to_char(now() at time zone 'UTC', 'YYYY-MM') as month,
      (select coalesce(sum(cost_usd), 0)::float from ${agentRuns} where org_id = ${orgId} and created_at >= ${THIS_MONTH}) as spent,
      (select coalesce(sum(usd), 0)::float from ${spendReservations} where org_id = ${orgId}) as reserved,
      (select coalesce(sum(cost_usd), 0)::float from ${agentRuns} where org_id = ${orgId} and ticket_id = ${ticketId}::uuid)
        + (select coalesce(sum(usd), 0)::float from ${spendReservations} where org_id = ${orgId} and ticket_id = ${ticketId}::uuid) as ticket`);
    const limit = Number(budget.monthlyLimitUsd);

    const warned = budget.warnedMonth === used.month ? budget.warnedPercent : 0;
    // Calls in progress usually cost less than they reserve, so they alone are no reason to warn.
    const percent = used.spent + maxUsd > limit ? 100 : used.spent >= limit * 0.8 ? 80 : 0;
    if (percent > warned) {
      await tx.update(budgets).set({ warnedPercent: percent, warnedMonth: used.month }).where(eq(budgets.orgId, orgId));
      await enqueue(tx, "budget-alert", { orgId, percent: percent as 80 | 100 });
    }
    if (used.spent + used.reserved + maxUsd > limit || used.ticket + maxUsd > TICKET_LIMIT_USD) return null;
    // Last, because every organisation waits for this one row.
    for (const r of crashed) await giveBack(tx, r, 0);
    if (!await claimTotal(tx, maxUsd)) return null;
    const [{ id }] = await tx.insert(spendReservations).values({ orgId, ticketId, usd: maxUsd.toFixed(6) }).returning({ id: spendReservations.id });
    return id;
  });
}

/** Counts a call in the total of all organisations. False if that would pass the total limit. */
async function claimTotal(tx: Tx, usd: number): Promise<boolean> {
  const limit = env.AI_MONTHLY_LIMIT_USD;
  if (usd > limit) return false;
  const rows = await tx.insert(totalSpend).values({ month: sql`to_char(now() at time zone 'UTC', 'YYYY-MM')`, usd: usd.toFixed(6) })
    .onConflictDoUpdate({ target: totalSpend.month, set: { usd: sql`${totalSpend.usd} + excluded.usd` },
      setWhere: sql`${totalSpend.usd} + excluded.usd <= ${limit}::numeric` }).returning();
  return rows.length > 0;
}

/** Corrects the total, in the month the call was counted in. */
async function giveBack(tx: Tx, held: typeof spendReservations.$inferSelect, actualUsd: number): Promise<void> {
  await tx.update(totalSpend).set({ usd: sql`${totalSpend.usd} - ${held.usd}::numeric + ${actualUsd.toFixed(6)}::numeric` })
    .where(eq(totalSpend.month, held.createdAt.toISOString().slice(0, 7)));
}

/** Call in the transaction that records the real cost, so the money is never counted twice or not at all. */
export async function settle(tx: Tx, orgId: string, reservationId: string, actualUsd: number): Promise<void> {
  const [held] = await tx.delete(spendReservations)
    .where(and(eq(spendReservations.orgId, orgId), eq(spendReservations.id, reservationId))).returning();
  if (held) await giveBack(tx, held, actualUsd);
}

export async function getSpend(tx: Tx, orgId: string): Promise<{ limitUsd: number; spentUsd: number }> {
  const [budget] = await tx.select().from(budgets).where(eq(budgets.orgId, orgId));
  const [{ spent }] = await tx.select({ spent: sql<number>`coalesce(sum(${agentRuns.costUsd}), 0)::float` }).from(agentRuns)
    .where(and(eq(agentRuns.orgId, orgId), sql`${agentRuns.createdAt} >= ${THIS_MONTH}`));
  return { limitUsd: Number(budget?.monthlyLimitUsd ?? DEFAULT_LIMIT_USD), spentUsd: spent };
}

export async function setLimit(tx: Tx, orgId: string, userId: string, limitUsd: number): Promise<void> {
  const { limitUsd: from } = await getSpend(tx, orgId);
  // A new limit deserves its own warnings.
  const set = { monthlyLimitUsd: String(limitUsd), warnedPercent: 0 };
  await tx.insert(budgets).values({ orgId, ...set }).onConflictDoUpdate({ target: budgets.orgId, set });
  await audit(tx, orgId, null, { type: "user", id: userId }, "budget.changed", { from, to: limitUsd });
}
