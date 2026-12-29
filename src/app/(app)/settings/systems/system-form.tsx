"use client";

import { useActionState } from "react";
import { saveSystemAction } from "./actions";

export function SystemForm({ id, name, owner, sensitive, levels }: { id?: string; name: string; owner: string; sensitive: boolean; levels: string }) {
  const [state, submit, busy] = useActionState(saveSystemAction, {});
  return (
    <form action={submit} className="mt-2 space-y-3">
      {id && <input type="hidden" name="id" value={id} />}
      <label className="block">Name<input className="field" name="name" defaultValue={name} required maxLength={100} /></label>
      <label className="block">Access levels, separated by commas<input className="field" name="levels" defaultValue={levels} placeholder="Read, Edit, Admin" required maxLength={1000} /></label>
      <label className="block">Email address of its owner<input className="field" name="owner" type="email" defaultValue={owner} maxLength={320} /></label>
      <label className="flex gap-2"><input type="checkbox" name="sensitive" defaultChecked={sensitive} />Sensitive: the owner must approve too</label>
      {state.error && <p role="alert" className="error">{state.error}</p>}
      {state.saved && <p role="status">Saved.</p>}
      <button className="button" disabled={busy}>Save system</button>
    </form>
  );
}
