"use client";

import { useState, useTransition } from "react";
import type { TicketDetail } from "../../../../core/queries";
import { assignApproverAction, provisionAction, requestAccessAction, type ActionResult } from "./actions";

const STATE = {
  unconfirmed: "Waiting for the employee to confirm.", awaiting_approval: "Waiting for approval.", approved: "Approved. Set up the access, then say so here.",
  denied: "Refused.", provisioned: "Set up.", expired: "Ended.",
};
const ROLE = { manager: "Manager", system_owner: "System owner" };
type System = { id: string; name: string; accessLevels: string[] };

export function AccessPanel({ ticketId, access: a, systems }: { ticketId: string; access: TicketDetail["access"]; systems: System[] }) {
  const [error, setError] = useState<string>();
  const [busy, start] = useTransition();
  const submit = (action: (form: FormData) => Promise<ActionResult>) => (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    start(async () => setError((await action(form).catch(() => ({ error: "Could not save. Try again." }))).error));
  };
  return (
    <section aria-label="Access request" className="space-y-3 rounded border border-neutral-400 p-4 wrap-anywhere">
      <h2 className="font-semibold">Access request</h2>
      {a && (
        <>
          <p>{a.system}, {a.level}{a.expiresOn && `, until ${a.expiresOn}`}</p>
          <p className="text-sm">Reason: {a.reason}</p>
          <p role="status">{STATE[a.state]}{a.problem && ` ${a.problem}`}</p>
          {a.approvals.length > 0 && <ul>{a.approvals.map((p) => (
            <li key={p.role}>{ROLE[p.role]}, {p.name}: {p.decision ?? "no answer yet"}{p.comment && `. Comment: ${p.comment}`}</li>))}</ul>}
          {a.note && <p className="text-sm">Note: {a.note}</p>}
        </>
      )}
      {a?.needsApprover && (
        <form className="flex flex-wrap items-end gap-3" onSubmit={submit((f) => assignApproverAction({ requestId: a.id, email: String(f.get("email")) }))}>
          <label className="grow">Email address of the employee who approves instead<input className="field" name="email" type="email" required /></label>
          <button className="button" disabled={busy}>Ask for approval</button>
        </form>
      )}
      {a?.state === "approved" && (
        <form className="flex flex-wrap items-end gap-3" onSubmit={submit((f) => provisionAction({ requestId: a.id, note: String(f.get("note")) }))}>
          <label className="grow">Note for the record, optional<input className="field" name="note" maxLength={1000} /></label>
          <button className="button" disabled={busy}>The access is set up</button>
        </form>
      )}
      {a?.state !== "provisioned" && systems.length > 0 && (
        <details>
          <summary>{a ? "Change what is requested" : "Start an access request"}</summary>
          <form className="mt-2 space-y-3" onSubmit={submit((f) => {
            const [systemId, level] = String(f.get("access")).split("\n");
            return requestAccessAction({ ticketId, systemId, level, reason: String(f.get("reason")), expiresOn: String(f.get("until")) || null });
          })}>
            <p className="text-sm">The employee gets an email to confirm this, and then it goes to whoever must approve.{a && " Earlier approvals no longer count."}</p>
            <label className="block">Access
              <select className="field" name="access" required defaultValue={a ? `${a.systemId}\n${a.level}` : ""}>
                <option value="" disabled>Choose</option>
                {systems.flatMap((s) => s.accessLevels.map((l) => <option key={s.id + l} value={`${s.id}\n${l}`}>{s.name}, {l}</option>))}
              </select></label>
            <label className="block">Reason<input className="field" name="reason" required maxLength={1000} defaultValue={a?.reason} /></label>
            <label className="block">Last day, only if temporary<input className="field" name="until" type="date" defaultValue={a?.expiresOn ?? ""} /></label>
            <button className="button" disabled={busy}>Ask the employee to confirm</button>
          </form>
        </details>
      )}
      {error && <p role="alert" className="error">{error}</p>}
    </section>
  );
}
