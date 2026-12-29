"use client";

import { useActionState } from "react";
import type { RefundLimits, ReturnPolicy } from "../../../../core/refund-policy";
import { saveLimitsAction, savePolicyAction, type SaveState } from "./actions";

const Result = ({ state }: { state: SaveState }) => <>{state.error && <p role="alert" className="error">{state.error}</p>}{state.saved && <p role="status">Saved.</p>}</>;

export function PolicyForm({ policy }: { policy: ReturnPolicy | null }) {
  const [state, submit, busy] = useActionState<SaveState, FormData>(savePolicyAction, {});
  return (
    <form action={submit} className="space-y-3">
      <label className="block">Days after delivery in which items may come back<input className="field" name="windowDays" type="number" min={0} max={3650} defaultValue={policy?.windowDays} required /></label>
      <label className="block">Conditions, sent to the shopper with each return<textarea className="field" name="conditions" rows={3} maxLength={1000} defaultValue={policy?.conditions} /></label>
      <label className="block">Product tags in Shopify that exclude an item, separated by commas<input className="field" name="excludedTags" placeholder="final-sale, custom-made" defaultValue={policy?.excludedTags.join(", ")} /></label>
      <label className="block">Who pays for sending it back
        <select key={policy?.returnShippingPaidBy} className="field" name="returnShippingPaidBy" defaultValue={policy?.returnShippingPaidBy ?? "customer"}><option value="customer">The shopper</option><option value="store">The shop</option></select></label>
      <Result state={state} />
      <button className="button" disabled={busy}>Save policy</button>
    </form>
  );
}

export function LimitsForm({ limits }: { limits?: RefundLimits }) {
  const [state, submit, busy] = useActionState<SaveState, FormData>(saveLimitsAction, {});
  return (
    <form action={submit} className="mt-2 space-y-3">
      {limits ? <input type="hidden" name="currency" value={limits.currency} />
        : <label className="block">Currency<input className="field" name="currency" placeholder="EUR" maxLength={3} required /></label>}
      <label className="block">Most for one refund<input className="field" name="perRefund" inputMode="decimal" defaultValue={limits?.perRefund ?? "0"} required /></label>
      <label className="block">Most for all refunds within 24 hours<input className="field" name="perDay" inputMode="decimal" defaultValue={limits?.perDay ?? "0"} required /></label>
      <label className="block">Oldest order in days<input className="field" name="maxOrderAgeDays" type="number" min={0} max={3650} defaultValue={limits?.maxOrderAgeDays ?? 60} required /></label>
      <Result state={state} />
      <button className="button" disabled={busy}>Save {limits ? limits.currency : "limits"}</button>
    </form>
  );
}
