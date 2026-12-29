"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { deleteDocAction, importUrlAction } from "./actions";

const FAILED = { error: "Could not save. Try again." };

export function AddKnowledge({ forEmployees }: { forEmployees: boolean }) {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [busy, start] = useTransition();
  const submit = (send: (form: FormData) => Promise<{ error?: string }>) => (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    start(async () => {
      const result = await send(new FormData(form)).catch(() => FAILED);
      setError(result.error);
      if (!result.error) { form.reset(); router.refresh(); }
    });
  };
  const readers = forEmployees && (
    <label>Who may read it<select className="field" name="audience" defaultValue="internal"><option value="internal">Only employees</option><option value="public">Anyone</option></select></label>
  );
  return (
    <section className="space-y-4" aria-label="Add knowledge">
      <form className="flex flex-wrap items-end gap-3" onSubmit={submit((f) => importUrlAction(String(f.get("url")), String(f.get("audience"))))}>
        <label className="grow">Web page<input className="field" name="url" type="url" required placeholder="https://" /></label>
        {readers}
        <button className="button" disabled={busy}>Add page</button>
      </form>
      <form className="flex flex-wrap items-end gap-3" onSubmit={submit(async (f) => (await fetch("/api/knowledge", { method: "POST", body: f })).json())}>
        <label className="grow">File: Markdown, text or PDF, up to 20 MB<input className="field" name="file" type="file" accept=".md,.markdown,.txt,.pdf" required /></label>
        {readers}
        <button className="button" disabled={busy}>Upload</button>
      </form>
      {error && <p role="alert" className="error">{error}</p>}
    </section>
  );
}

export function DocButtons({ docId, title, url }: { docId: string; title: string; url: string | null }) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, start] = useTransition();
  const run = (action: () => Promise<{ error?: string }>) => start(async () => setError((await action().catch(() => FAILED)).error));
  return (
    <span className="flex flex-wrap gap-2">
      {error && <span role="alert" className="error">{error}</span>}
      {url && <button className="button-quiet" disabled={busy} aria-label={`Refresh ${title}`} onClick={() => run(() => importUrlAction(url))}>Refresh</button>}
      {confirming
        ? <><button className="button-quiet" disabled={busy} onClick={() => run(() => deleteDocAction(docId))}>Confirm delete</button>
          <button className="button-quiet" onClick={() => setConfirming(false)}>Keep</button></>
        : <button className="button-quiet" aria-label={`Delete ${title}`} onClick={() => setConfirming(true)}>Delete</button>}
    </span>
  );
}
