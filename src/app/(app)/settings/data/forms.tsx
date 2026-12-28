"use client";

import Link from "next/link";
import { useActionState, useState, useTransition } from "react";
import { deleteOrgAction, eraseCustomerAction, findCustomerAction, type EraseState } from "./actions";

export function EraseCustomer() {
  const [state, setState] = useState<EraseState>({});
  const [busy, start] = useTransition();
  const run = (action: () => Promise<EraseState>) => start(async () => setState(await action().catch(() => ({ error: "That did not work. Try again." }))));
  const { error, found, report } = state;
  return (
    <div className="space-y-3 wrap-anywhere">
      <form className="flex items-end gap-3" onSubmit={(e) => { e.preventDefault(); const email = String(new FormData(e.currentTarget).get("email")); run(() => findCustomerAction(email)); }}>
        <label className="block grow">Customer&apos;s email address<input className="field" type="email" name="email" required /></label>
        <button className="button-quiet" disabled={busy}>Find</button>
      </form>
      {error && <p role="alert" className="error">{error}</p>}
      {found && (
        <div className="space-y-3 rounded border border-neutral-300 p-4">
          <p><strong>{found.name}</strong>, {found.email}, {found.tickets} {found.tickets === 1 ? "ticket" : "tickets"}. This cannot be undone.</p>
          <button className="button" disabled={busy} onClick={() => run(() => eraseCustomerAction(found.id))}>Erase this customer</button>
        </div>
      )}
      {report && (
        <div role="status" className="space-y-2">
          <p>Erased the customer and the text of {report.tickets} {report.tickets === 1 ? "ticket" : "tickets"}.</p>
          {report.issues.length > 0 && <p>Check these issues in your issue tracker yourself: {report.issues.map((i) => <a key={i.key} className="link mr-2" href={i.url} target="_blank" rel="noreferrer">{i.key}</a>)}</p>}
          {report.mentionedIn.length > 0 && <p>Other tickets still name this address. Decide about these yourself: {report.mentionedIn.map((n) => <Link key={n} className="link mr-2" href={`/tickets/${n}`}>#{n}</Link>)}</p>}
        </div>
      )}
    </div>
  );
}

export function DeleteOrg({ name }: { name: string }) {
  const [state, action, busy] = useActionState(deleteOrgAction, {});
  return (
    <form action={action} className="mt-3 space-y-3">
      <p>This deletes every ticket, article and setting, disconnects other services, and deletes the accounts of members who are in no other organisation. Nobody can use your support address again. It cannot be undone.</p>
      <label className="block">Type <strong>{name}</strong> to confirm<input className="field" name="name" required autoComplete="off" /></label>
      {state.error && <p role="alert" className="error">{state.error}</p>}
      <button className="button" disabled={busy}>Delete {name} for good</button>
    </form>
  );
}
