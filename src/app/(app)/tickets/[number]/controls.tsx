"use client";

import { useState, useTransition } from "react";
import { PRIORITIES, STATUSES } from "../../../../core/types";
import { retryDeliveryAction, updateTicketAction } from "./actions";

const FAILED = "Could not save. Try again.";

export function TicketControls({ ticketId, status, priority, assigneeId, type, types, members }: {
  ticketId: string; status: string; priority: string; assigneeId: string | null;
  type: string | null; types: { key: string; label: string }[]; members: { userId: string; name: string }[];
}) {
  const [error, setError] = useState<string>();
  const [busy, start] = useTransition();
  const save = (change: { status?: string; priority?: string; assigneeId?: string | null; type?: string }) =>
    start(async () => setError((await updateTicketAction({ ticketId, ...change }).catch(() => ({ error: FAILED }))).error));
  return (
    <div className="flex flex-wrap gap-4">
      <label>Status
        <select className="field capitalize" disabled={busy} value={status} onChange={(e) => save({ status: e.target.value })}>
          {STATUSES.filter((s) => s !== "new" || status === "new").map((s) => <option key={s}>{s}</option>)}
        </select>
      </label>
      <label>Priority
        <select className="field capitalize" disabled={busy} value={priority} onChange={(e) => save({ priority: e.target.value })}>
          {PRIORITIES.map((p) => <option key={p}>{p}</option>)}
        </select>
      </label>
      <label>Type
        <select className="field" disabled={busy} value={type ?? ""} onChange={(e) => save({ type: e.target.value })}>
          {!type && <option value="">Not set</option>}
          {types.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
        </select>
      </label>
      <label>Assignee
        <select className="field" disabled={busy} value={assigneeId ?? ""} onChange={(e) => save({ assigneeId: e.target.value || null })}>
          <option value="">Unassigned</option>
          {assigneeId && !members.some((m) => m.userId === assigneeId) && <option value={assigneeId}>Former member</option>}
          {members.map((m) => <option key={m.userId} value={m.userId}>{m.name}</option>)}
        </select>
      </label>
      {error && <p role="alert" className="error w-full">{error}</p>}
    </div>
  );
}

export function SendAgain({ messageId, uncertain }: { messageId: string; uncertain: boolean }) {
  const [error, setError] = useState<string>();
  const [busy, start] = useTransition();
  return (
    <p className="flex flex-wrap items-center gap-2">
      <strong className="error">{uncertain ? "Delivery unknown" : "Delivery failed"}</strong>
      {uncertain && <span>The customer may already have this reply.</span>}
      <button className="button-quiet" disabled={busy} onClick={() =>
        start(async () => setError((await retryDeliveryAction({ messageId }).catch(() => ({ error: FAILED }))).error))}>
        Send again
      </button>
      {error && <span role="alert" className="error">{error}</span>}
    </p>
  );
}
