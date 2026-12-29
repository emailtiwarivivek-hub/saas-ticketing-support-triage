"use client";

import { useState, useTransition } from "react";
import { decideAction, sendCodeAction, type Answer } from "./actions";

export function Decide({ token, paramsHash }: { token: string; paramsHash: string }) {
  const [{ error, sent }, setAnswer] = useState<Answer>({});
  const [busy, start] = useTransition();
  const run = (work: () => Promise<Answer>) => start(async () => {
    const answer = await work().catch(() => ({ error: "Could not save. Try again." }));
    setAnswer((before) => ({ sent: before.sent, ...answer }));
  });
  return (
    <div className="space-y-4">
      <p>To decide, you need a code. We send it to your work email address.</p>
      <button className={sent ? "button-quiet" : "button"} disabled={busy} onClick={() => run(() => sendCodeAction(token))}>{sent ? "Send a new code" : "Send me a code"}</button>
      {sent && (
        <form className="space-y-4" onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget), decision = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "approved" ? "approved" as const : "denied" as const;
          run(() => decideAction(token, { code: String(form.get("code")), comment: String(form.get("comment")), paramsHash, decision }));
        }}>
          <label className="block">Code from the email<input className="field" name="code" inputMode="numeric" autoComplete="one-time-code" required maxLength={20} /></label>
          <label className="block">Comment for IT, optional. The employee does not see it.<textarea className="field" name="comment" rows={2} maxLength={1000} /></label>
          <div className="flex flex-wrap gap-3">
            <button className="button" value="approved" disabled={busy}>Approve</button>
            <button className="button-quiet" value="denied" disabled={busy}>Refuse</button>
          </div>
        </form>
      )}
      {error && <p role="alert" className="error">{error}</p>}
    </div>
  );
}
