"use client";

import { useState, useTransition } from "react";
import { addNoteAction, sendReplyAction } from "./actions";
import { DraftPanel, type Draft } from "./draft-panel";

export function ReplyForm({ ticketId, latestMessageId, draft, inZendesk }: { inZendesk: boolean; ticketId: string; latestMessageId: string; draft: Draft | null }) {
  const [mode, setMode] = useState<"reply" | "note">("reply");
  const [text, setText] = useState("");
  // Fixed when typing starts, so a customer message that arrives meanwhile is noticed before sending.
  const [seen, setSeen] = useState(latestMessageId);
  // The draft the text began as. Clearing the text forgets it.
  const [draftId, setDraftId] = useState<string>();
  const [aiNotice, setAiNotice] = useState(true);
  const [error, setError] = useState<string>();
  const [busy, start] = useTransition();
  const isNote = mode === "note";

  return (<>
    {draft && draft.id !== draftId && <DraftPanel key={draft.id} draft={draft} onUse={() => {
      if (!text) setSeen(latestMessageId);
      setText(text ? `${text}\n\n${draft.body}` : draft.body);
      setDraftId(draft.id);
      setMode("reply");
      document.getElementById("reply-text")?.focus();
    }} />}
    <form className="space-y-3" onSubmit={(e) => {
      e.preventDefault();
      start(async () => {
        const result = await (isNote
          ? addNoteAction({ ticketId, bodyText: text })
          : sendReplyAction({ ticketId, bodyText: text, lastSeenMessageId: text ? seen : latestMessageId, draftId, aiNotice })
        ).catch(() => ({ error: "Could not save. Your text is still here; try again." }));
        setError(result.error);
        if (!result.error) { setText(""); if (!isNote) setDraftId(undefined); }
      });
    }}>
      <div className="flex gap-2" role="group" aria-label="Message type">
        {(["reply", "note"] as const).map((m) => (
          <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}
            className={`button-quiet ${mode === m ? "font-semibold underline" : ""}`}>
            {m === "reply" ? "Reply" : "Internal note"}
          </button>
        ))}
      </div>
      <label className="block">
        <span className="text-sm">{isNote ? inZendesk ? "Only your team sees this note, here and in Zendesk" : "Only your team sees this note" : inZendesk ? "Zendesk sends this to the customer" : "The customer receives this by email"}</span>
        <textarea id="reply-text" className={`field ${isNote ? "note" : ""}`} rows={6} required maxLength={50_000} value={text}
          onChange={(e) => {
            if (!text) setSeen(latestMessageId);
            setText(e.target.value);
            if (!e.target.value) setDraftId(undefined);
          }} />
      </label>
      {!isNote && draftId && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={aiNotice} onChange={(e) => setAiNotice(e.target.checked)} />
          Tell the customer that AI helped write this
        </label>
      )}
      {error && <p role="alert" className="error">{error}</p>}
      {!isNote && text && seen !== latestMessageId && (
        <p role="status" className="flex flex-wrap items-center gap-2">
          Something new was added while you were writing. Review it above before you send.
          <button type="button" className="button-quiet" onClick={() => { setSeen(latestMessageId); setError(undefined); }}>
            I have read it
          </button>
        </p>
      )}
      <button className="button" disabled={busy}>{isNote ? "Add note" : "Send reply"}</button>
    </form>
  </>);
}
