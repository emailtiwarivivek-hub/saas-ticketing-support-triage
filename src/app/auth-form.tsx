"use client";

import { useState, type ReactNode } from "react";

export type Field = {
  name: string; label: string; type?: string; autoComplete?: string;
  minLength?: number; pattern?: string; hint?: string; defaultValue?: string;
};
type Result = { error?: { message?: string } | null };

/** A labelled form that shows the error, or `done` once `submit` succeeds. */
export function AuthForm({ fields, button, submit, done }: {
  fields: Field[]; button: string; submit: (values: Record<string, string>) => Promise<Result>; done?: ReactNode;
}) {
  const [state, setState] = useState<{ busy?: boolean; error?: string; done?: boolean }>({});
  if (state.done && done) return <p role="status">{done}</p>;
  return (
    <form className="space-y-4" onSubmit={async (e) => {
      e.preventDefault();
      const values = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
      setState({ busy: true });
      try {
        const { error } = await submit(values);
        setState(error ? { error: error.message || "Something went wrong. Try again." } : { done: true });
      } catch {
        setState({ error: "Could not reach the server. Try again." });
      }
    }}>
      {fields.map(({ label, hint, ...input }) => (
        <label key={input.name} className="block">
          {label}
          <input className="field" required {...input} title={hint} />
          {hint && <span className="text-sm opacity-75">{hint}</span>}
        </label>
      ))}
      {state.error && <p role="alert" className="error">{state.error}</p>}
      <button className="button" disabled={state.busy}>{button}</button>
    </form>
  );
}

export const CURRENT_PASSWORD: Field = { name: "password", label: "Password", type: "password", autoComplete: "current-password" };
export const CODE: Field = {
  name: "code", label: "Code from your authenticator app", autoComplete: "one-time-code", pattern: "[0-9]{6}", hint: "6 digits" };
export const EMAIL: Field = { name: "email", label: "Email", type: "email", autoComplete: "email" };
export const NEW_PASSWORD: Field = {
  name: "password", label: "Password", type: "password", autoComplete: "new-password", minLength: 12, hint: "At least 12 characters",
};
