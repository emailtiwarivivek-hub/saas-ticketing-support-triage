"use client";

import { useActionState } from "react";
import { connectAction } from "./actions";

export function ConnectForm({ provider, label, account }: { provider: string; label: string; account?: { label: string; example: string } }) {
  const [state, submit, busy] = useActionState(connectAction, {});
  return (
    <form action={submit} className="space-y-3">
      <input type="hidden" name="provider" value={provider} />
      {account && <label className="block">{account.label}<input className="field" name="account" placeholder={account.example} autoComplete="off" required maxLength={200} /></label>}
      {state.error && <p role="alert" className="error">{state.error}</p>}
      <button className="button" disabled={busy}>{label}</button>
    </form>
  );
}
