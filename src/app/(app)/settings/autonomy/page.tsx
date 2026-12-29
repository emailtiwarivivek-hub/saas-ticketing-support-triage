import Link from "next/link";
import { hasTwoFactor, requireMember } from "../../../../auth/session";
import { agentVersion } from "../../../../agent/version";
import { eligibility, getModes, listReviews } from "../../../../core/autonomy";
import { getSpend, MAX_LIMIT_USD } from "../../../../core/budget";
import { getPack } from "../../../../core/pack";
import { withTenant } from "../../../../db/tenant";
import { PACKS } from "../../../../packs/registry";
import { setLimitAction, setModeAction, setPackAction, stopAllAction } from "./actions";

const NOW = {
  shadow: "Only compare: admins see drafts, on the comparison page", approve: "Your team sees drafts, and a person sends them",
  auto: "Sent automatically after 2 minutes, when every check passes",
};

export default async function Autonomy() {
  const me = await requireMember();
  const canManage = me.role !== "member", twoFactor = await hasTwoFactor();
  const { pack, types, spend } = await withTenant(me.orgId, async (tx) => {
    const pack = await getPack(tx, me.orgId), modes = await getModes(tx, me.orgId), types = [];
    for (const t of pack.ticketTypes)
      types.push({ ...t, mode: modes.get(t.key) ?? "shadow" as const, earned: eligibility(await listReviews(tx, me.orgId, t.key, agentVersion(pack))) });
    return { pack, types, spend: await getSpend(tx, me.orgId) };
  });
  const button = (type: { key: string; label: string }, mode: string, label: string) => canManage && (
    <form action={setModeAction}>
      <input type="hidden" name="ticketType" value={type.key} />
      <input type="hidden" name="mode" value={mode} />
      <button className="button-quiet" aria-label={`${label} for ${type.label}`}>{label}</button>
    </form>
  );
  return (
    <main className="mx-auto max-w-2xl space-y-6 p-6">
      <h1 className="text-2xl font-semibold">What the AI may do</h1>
      {canManage && (
        <form action={setPackAction} className="flex items-end gap-3">
          <label className="block grow">
            Your support team works for
            <select key={pack.id} name="pack" className="field" defaultValue={pack.id}>
              {PACKS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </label>
          <button className="button">Save</button>
        </form>
      )}
      <p className="text-sm">This decides the ticket types, the rules for passing tickets to a person, and what the AI can look up. Earlier tickets keep their type.</p>
      {pack.directory && <p>For this kind of team, keep the lists of <Link className="link" href="/settings/employees">employees</Link> and <Link className="link" href="/settings/systems">systems</Link>. Confirming and approving access starts once “Access request” shows drafts.</p>}
      {pack.actions.includes("propose_refund") && <p>For an online shop, <Link className="link" href="/settings/connections">connect Shopify</Link> and set the <Link className="link" href="/settings/refunds">return policy and refund limits</Link>. Until then, no refund or return is suggested.</p>}
      <p>Start with “Only compare”, and turn on drafts for a ticket type once <Link className="link" href="/results/drafts">the comparison</Link> looks good. Some types can later be answered without a person, after enough drafts were good.</p>
      {types.some((t) => t.mode === "auto") && (
        <form action={stopAllAction} className="flex flex-wrap items-center gap-3">
          <button className="button">Stop all automatic replies</button>
          <span>Also stops replies that are waiting. A person then approves each one.</span>
        </form>
      )}
      <ul className="divide-y divide-neutral-300">
        {types.map((t) => (
          <li key={t.key} className="space-y-2 py-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span><strong>{t.label}</strong><br />{NOW[t.mode]}</span>
              <span className="flex flex-wrap gap-2">
                {t.mode === "shadow" && button(t, "approve", "Show drafts")}
                {t.mode === "approve" && button(t, "shadow", "Only compare")}
                {t.mode === "approve" && t.canAutoSend && t.earned.eligible && twoFactor && button(t, "auto", "Send automatically")}
                {t.mode === "auto" && button(t, "approve", "Stop automatic replies")}
              </span>
            </div>
            {t.canAutoSend && t.mode !== "auto" && (
              <p className="text-sm">{t.earned.reviewed > 0 && `${Math.round(t.earned.goodRate * 100)}% of the last ${t.earned.reviewed} reviewed drafts were good. `}
                {t.earned.eligible ? `Automatic replies are possible${t.mode === "shadow" ? " after your team sees drafts" : ""}.` : `For automatic replies: ${t.earned.missing.join(", ")}.`}
                {canManage && t.earned.eligible && !twoFactor && <> First <Link className="link" href="/settings/security">turn on two-step sign-in</Link> for yourself.</>}</p>
            )}
          </li>
        ))}
      </ul>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Monthly limit</h2>
        <p>The AI has cost ${spend.spentUsd.toFixed(2)} of ${spend.limitUsd} this month. At the limit, tickets continue without it until the next month. Admins get an email at 80% and at the limit.</p>
        {canManage && (
          <form action={setLimitAction} className="flex items-end gap-3">
            <label className="block grow">
              US dollars per month
              <input key={spend.limitUsd} className="field" name="limit" type="number" min={0} max={MAX_LIMIT_USD} step={1} defaultValue={spend.limitUsd} required />
            </label>
            <button className="button">Save limit</button>
          </form>
        )}
      </section>
    </main>
  );
}
