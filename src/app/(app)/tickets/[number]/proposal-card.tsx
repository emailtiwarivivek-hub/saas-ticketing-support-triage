"use client";

import { useState, useTransition } from "react";
import type { TicketDetail } from "../../../../core/queries";
import { decideAction, linkInsteadAction, retryProposalAction, type ActionResult } from "./actions";

export function ProposalCard({ proposal: p }: { proposal: TicketDetail["proposals"][number] }) {
  const [error, setError] = useState<string>();
  const [busy, start] = useTransition();
  const run = (action: () => Promise<ActionResult>) =>
    start(async () => setError((await action().catch(() => ({ error: "Could not save. Try again." }))).error));
  const decide = (decision: "approve" | "reject") => () => run(() => decideAction({ proposalId: p.id, decision, paramsHash: p.paramsHash }));
  const failed = p.status === "failed" || p.status === "unknown";

  return (
    <section aria-label="Suggested action" className="space-y-3 rounded border border-blue-700 p-4 wrap-anywhere dark:border-blue-300">
      <h2 className="font-semibold">{p.title}</h2>
      {p.details && <p className="whitespace-pre-wrap">{p.details}</p>}
      {p.reason && <p className="text-sm">Reason given: {p.reason}</p>}
      {(p.status === "approved" || p.status === "running") && <p role="status">Approved. Working on it.</p>}
      {p.status === "failed" && <p className="error">This did not work. {p.problem}</p>}
      {p.status === "unknown" && <p className="error">The connected service did not answer, so we do not know if this worked. Checking again will not do it twice.</p>}
      {failed && (
        <div className="flex flex-wrap gap-2">
          <button className="button" disabled={busy} onClick={() => run(() => retryProposalAction({ proposalId: p.id }))}>{p.status === "failed" ? "Try again" : "Check again"}</button>
          <button className="button-quiet" disabled={busy} onClick={decide("reject")}>Dismiss</button>
        </div>
      )}
      {p.status === "proposed" && (
        <>
          <div className="flex flex-wrap gap-2">
            <button className="button" disabled={busy} onClick={decide("approve")}>{p.approve ?? "Approve"}</button>
            <button className="button-quiet" disabled={busy} onClick={decide("reject")}>Reject</button>
          </div>
          {p.candidates.length > 0 && (
            <details>
              <summary>Link to a different issue</summary>
              <ul className="mt-2 space-y-2">
                {p.candidates.map((c) => (
                  <li key={c.externalId} className="flex flex-wrap items-center gap-3">
                    <a className="link" href={c.url} target="_blank" rel="noreferrer">{c.key} {c.title}</a>
                    <button className="button-quiet" disabled={busy} aria-label={`Link to ${c.key}`}
                      onClick={() => run(() => linkInsteadAction({ proposalId: p.id, externalId: c.externalId }))}>Link</button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      {error && <p role="alert" className="error">{error}</p>}
    </section>
  );
}
