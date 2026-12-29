import { requireMember } from "../../../../auth/session";
import { money, show } from "../../../../core/money";
import { getPolicy, listLimits } from "../../../../core/refund-policy";
import { withTenant } from "../../../../db/tenant";
import { LimitsForm, PolicyForm } from "./forms";

export default async function Refunds() {
  const me = await requireMember(), canManage = me.role !== "member";
  const { policy, limits } = await withTenant(me.orgId, async (tx) => ({ policy: await getPolicy(tx, me.orgId), limits: await listLimits(tx, me.orgId) }));
  return (
    <main className="mx-auto max-w-2xl space-y-8 p-6">
      <h1 className="text-2xl font-semibold">Returns and refunds</h1>
      <p>A teammate approves every return and refund. These rules decide which ones can be suggested at all, and are checked again when one is approved.</p>
      <section className="space-y-3" aria-label="Return policy">
        <h2 className="text-lg font-semibold">Return policy</h2>
        {canManage ? <PolicyForm policy={policy} />
          : <p>{policy ? `Items may come back within ${policy.windowDays} days of delivery.` : "Not entered yet. An admin can enter it."}</p>}
      </section>
      <section className="space-y-3" aria-label="Refund limits">
        <h2 className="text-lg font-semibold">Refund limits</h2>
        <p>Each currency needs its own limits. In any other currency nothing is refunded here. Refunds made in Shopify itself do not count.</p>
        <ul className="divide-y divide-neutral-300">
          {limits.map((l) => (
            <li key={l.currency} className="py-3">
              <p>Up to <strong>{show(money(l.perRefund, l.currency))}</strong> per refund and {show(money(l.perDay, l.currency))} within 24 hours, for orders of the last {l.maxOrderAgeDays} days.</p>
              {canManage && <details><summary>Change {l.currency}</summary><LimitsForm limits={{ currency: l.currency, perRefund: l.perRefund, perDay: l.perDay, maxOrderAgeDays: l.maxOrderAgeDays }} /></details>}
            </li>
          ))}
        </ul>
        {!limits.length && <p>No limits yet, so nothing can be refunded.</p>}
        {canManage && <><h3 className="font-semibold">Add a currency</h3><LimitsForm key={limits.length} /></>}
      </section>
    </main>
  );
}
