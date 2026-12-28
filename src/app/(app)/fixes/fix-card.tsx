"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import type { listFixes } from "../../../core/fix-updates";
import { fixMessage } from "../../../core/fix-message";
import { LocalTime } from "../live";
import { announceFixAction } from "./actions";

export function FixCard({ fix }: { fix: Awaited<ReturnType<typeof listFixes>>[number] }) {
  const [note, setNote] = useState("");
  // Nothing can be added to these, so a teammate must write to the customer another way.
  const closed = fix.tickets.filter((t) => t.closed);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [reviewing, setReviewing] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, start] = useTransition();
  const chosen = fix.tickets.filter((t) => !t.closed && !skipped.includes(t.id));
  const messages = `${chosen.length} ${chosen.length === 1 ? "message" : "messages"}`;
  return (
    <section aria-label={fix.key} className="space-y-4 rounded border border-neutral-300 p-4 wrap-anywhere">
      <h2 className="font-semibold"><a className="link" href={fix.url} target="_blank" rel="noreferrer">{fix.key}</a> {fix.title}</h2>
      {fix.completedAt && <p className="text-sm">Completed <LocalTime iso={new Date(fix.completedAt).toISOString()} /></p>}
      {!reviewing ? (
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); setReviewing(true); }}>
          <p>A completed issue does not always mean that the fix is released. Continue only when customers can use the fix.</p>
          <label className="block">What changed, in words for customers
            <textarea className="field" rows={3} required maxLength={5000} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <fieldset className="space-y-1">
            <legend className="font-medium">Tell these customers</legend>
            {fix.tickets.filter((t) => !t.closed).map((t) => (
              <div key={t.id} className="flex items-center gap-2">
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={!skipped.includes(t.id)}
                    onChange={(e) => setSkipped(e.target.checked ? skipped.filter((id) => id !== t.id) : [...skipped, t.id])} />
                  {t.name}
                </label>
                <Link className="link" href={`/tickets/${t.number}`}>#{t.number} {t.subject}</Link>
              </div>
            ))}
          </fieldset>
          {closed.length > 0 && <p>Closed in Zendesk, so we cannot tell these customers: {closed.map((t) => <Link key={t.id} className="link mr-2" href={`/tickets/${t.number}`}>#{t.number} {t.name}</Link>)}</p>}
          <button className="button" disabled={!chosen.length}>Review {messages}</button>
        </form>
      ) : (
        <div className="space-y-4">
          <p>Each customer gets a separate message, and the ticket is marked as solved.</p>
          <ul className="space-y-3">
            {chosen.map((t) => <li key={t.id} className="whitespace-pre-wrap rounded border border-neutral-300 p-3">{fixMessage(t.name, note)}</li>)}
          </ul>
          <div className="flex gap-2">
            <button className="button" disabled={busy} onClick={() => start(async () => {
              const result = await announceFixAction({ issueId: fix.id, releaseNote: note, ticketIds: chosen.map((t) => t.id) })
                .catch(() => ({ error: "Could not send. Try again." }));
              setError(result.error);
              if (!result.error) setReviewing(false);
            })}>The fix is live. Send {messages}</button>
            <button className="button-quiet" disabled={busy} onClick={() => setReviewing(false)}>Back</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="error">{error}</p>}
    </section>
  );
}
