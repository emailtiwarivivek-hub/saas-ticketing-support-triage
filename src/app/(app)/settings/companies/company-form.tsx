"use client";

import { useActionState } from "react";
import { saveCompanyAction } from "./actions";

export function CompanyForm({ id, name, domain, vip }: { id?: string; name: string; domain: string; vip: boolean }) {
  const [state, submit, busy] = useActionState<{ error?: string; saved?: boolean }, FormData>(saveCompanyAction, {});
  return (
    <form action={submit} className="mt-2 space-y-3">
      {id && <input type="hidden" name="id" value={id} />}
      <label className="block">Name<input className="field" name="name" maxLength={100} defaultValue={name} required /></label>
      <label className="block">Email domain<input className="field" name="domain" placeholder="acme.com" defaultValue={domain} required /></label>
      <label className="flex gap-2"><input type="checkbox" name="vip" defaultChecked={vip} />VIP: a person answers every ticket, and the AI only writes a summary</label>
      {state.error && <p role="alert" className="error">{state.error}</p>}
      {state.saved && <p role="status">Saved.</p>}
      <button className="button" disabled={busy}>Save company</button>
    </form>
  );
}
