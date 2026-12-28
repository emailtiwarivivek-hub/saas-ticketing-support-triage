"use client";

import { useEffect, useState, useTransition } from "react";
import type { TicketDetail } from "../../../../core/queries";
import { discardDraftAction, stopAutoSendAction } from "./actions";

export type Draft = NonNullable<TicketDetail["draft"]>;

function SendingSoon({ draftId, at }: { draftId: string; at: Date }) {
  const [left, setLeft] = useState<number>();
  const [error, setError] = useState<string>();
  const [busy, start] = useTransition();
  useEffect(() => {
    const timer = setInterval(() => setLeft(Math.max(0, Math.ceil((at.getTime() - Date.now()) / 1000))), 1000);
    return () => clearInterval(timer);
  }, [at]);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <p><strong>{left === 0 ? "Sending now" : left === undefined ? "Sending soon" : `Sending in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`}</strong>, unless someone stops it.</p>
      <button className="button" disabled={busy} onClick={() => start(async () =>
        setError((await stopAutoSendAction({ draftId }).catch(() => ({ error: "Could not stop it. Try again." }))).error))}>Stop</button>
      {error && <p role="alert" className="error">{error}</p>}
    </div>
  );
}

export function DraftPanel({ draft, onUse }: { draft: Draft; onUse: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, start] = useTransition();
  const sources = [...new Map(draft.citations.map((c) => [c.chunkId, c])).values()];
  const numberOf = (id: string) => sources.findIndex((s) => s.chunkId === id) + 1;
  const ends = [...new Set(draft.citations.map((c) => c.end))].sort((a, b) => a - b);
  const problems = draft.checks.claims.filter((c) => !c.supported);
  const blocked = draft.status === "blocked";
  // Someone is editing it now, so the AI must not send its own version meanwhile. If it was just sent, sending again reports a conflict.
  const use = () => { if (draft.autoSendAt) void stopAutoSendAction({ draftId: draft.id }).catch(() => {}); onUse(); };

  return (
    <section aria-labelledby="draft-title" className="space-y-3 rounded border border-blue-700 p-4 dark:border-blue-300">
      <div className="flex flex-wrap justify-between gap-x-4">
        <h2 id="draft-title" className="font-semibold">Suggested reply</h2>
        <span className="text-sm">{sources.length ? `Based on ${sources.length} ${sources.length === 1 ? "source" : "sources"}` : "No sources used"}</span>
      </div>
      {draft.autoSendAt && <SendingSoon draftId={draft.id} at={draft.autoSendAt} />}
      {blocked && (
        <div>
          <p className="error font-medium">Check these statements. No source supports them:</p>
          <ul className="list-disc pl-6">{problems.map((c, i) => <li key={i}>“{c.text}” <span className="opacity-75">{c.reason}</span></li>)}</ul>
        </div>
      )}
      <p className="whitespace-pre-wrap wrap-anywhere">
        {[...ends, draft.body.length].map((end, i) => {
          const cited = [...new Set(draft.citations.filter((c) => c.end === end).map((c) => numberOf(c.chunkId)))];
          return <span key={i}>{draft.body.slice(ends[i - 1] ?? 0, end)}{i < ends.length && cited.map((n) => <sup key={n}> [{n}]</sup>)}</span>;
        })}
      </p>
      {sources.length > 0 && (
        <ol className="space-y-1 text-sm">
          {sources.map((s, i) => (
            <li key={s.chunkId}><details><summary>[{i + 1}] {s.label}</summary><p className="whitespace-pre-wrap pl-6">{s.quotedText}</p></details></li>
          ))}
        </ol>
      )}
      <div className="flex flex-wrap gap-2">
        {!blocked ? <button className="button" onClick={use}>Use reply</button>
          : confirming ? <button className="button" onClick={onUse}>I checked them, edit this reply</button>
          : <button className="button-quiet" onClick={() => setConfirming(true)}>Use anyway</button>}
        <button className="button-quiet" disabled={busy} onClick={() => start(async () =>
          setError((await discardDraftAction({ draftId: draft.id }).catch(() => ({ error: "Could not save. Try again." }))).error))}>Discard</button>
      </div>
      {error && <p role="alert" className="error">{error}</p>}
    </section>
  );
}

export function Brief({ brief, reasons }: { brief: NonNullable<TicketDetail["brief"]> | null; reasons: string[] }) {
  const list = (title: string, items: string[]) => items.length > 0 &&
    <div><h3 className="font-medium">{title}</h3><ul className="list-disc pl-6">{items.map((x, i) => <li key={i}>{x}</li>)}</ul></div>;
  return (
    <section aria-labelledby="brief-title" className="space-y-3 rounded border border-neutral-400 p-4 wrap-anywhere">
      <h2 id="brief-title" className="font-semibold">For you to handle</h2>
      {reasons.length > 0 && <p>Why: {reasons.join(", ")}</p>}
      {brief && <>
        <p>{brief.problem}</p>
        <p><strong>Customer wants:</strong> {brief.customerWants}</p>
        {list("Already tried", brief.tried)}
        {list("Evidence", brief.evidence.map((e) => `“${e.text}” (${e.source})`))}
        {list("Still missing", brief.missing)}
        <p><strong>Suggested next step:</strong> {brief.nextStep}</p>
      </>}
    </section>
  );
}
