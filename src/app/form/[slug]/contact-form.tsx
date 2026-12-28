"use client";

import { startTransition, useActionState } from "react";
import { submitFormAction } from "./actions";

type State = { error?: string; sent?: boolean };

export function ContactForm({ slug }: { slug: string }) {
  const [state, submit, busy] = useActionState(
    (before: State, form: FormData): Promise<State> =>
      submitFormAction(slug, before, form).catch(() => ({ error: "Could not send. Your text is still here; try again." })), {});
  if (state.sent) return <p role="status">Thank you. We will reply by email.</p>;
  return (
    // onSubmit rather than action: a form action would clear the fields after an error.
    <form className="space-y-4" onSubmit={(e) => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      startTransition(() => submit(form));
    }}>
      <label className="block">Your name<input className="field" name="name" autoComplete="name" maxLength={200} /></label>
      <label className="block">Email<input className="field" name="email" type="email" autoComplete="email" required maxLength={320} /></label>
      <label className="block">Subject<input className="field" name="subject" required maxLength={500} /></label>
      <label className="block">Message<textarea className="field" name="message" rows={8} required maxLength={50_000} /></label>
      <div hidden><label>Leave this empty<input name="website" tabIndex={-1} autoComplete="off" /></label></div>
      {state.error && <p role="alert" className="error">{state.error}</p>}
      <button className="button" disabled={busy}>Send</button>
    </form>
  );
}
