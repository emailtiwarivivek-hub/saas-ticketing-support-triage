"use client";

import { useState, useTransition } from "react";
import type { ImportResult } from "../../../../core/directory";
import { importAction, previewAction } from "./actions";

const MAX_BYTES = 900_000;

export function ImportForm() {
  const [csv, setCsv] = useState("");
  const [preview, setPreview] = useState<ImportResult>();
  const [confirmed, setConfirmed] = useState(false);
  const [message, setMessage] = useState<{ error?: string; done?: string }>({});
  const [busy, start] = useTransition();
  const run = (work: () => Promise<void>) => start(() => work().catch(() => setMessage({ error: "Could not read or save the list. Try again." })));
  const choose = (file?: File) => run(async () => {
    setPreview(undefined); setConfirmed(false); setMessage({});
    if (!file) return;
    if (file.size > MAX_BYTES) return setMessage({ error: "The file is larger than 900 KB." });
    const text = await file.text();
    setCsv(text);
    setPreview(await previewAction(text));
  });
  const save = () => run(async () => {
    const result = await importAction(csv, confirmed);
    if (!result.saved) return setPreview(result);
    setPreview(undefined);
    setMessage({ done: "The list was saved." });
  });
  return (
    <section className="space-y-4" aria-label="Upload the list">
      <label className="block">CSV file with the columns email, name, department, manager_email
        <input className="field" type="file" accept=".csv,text/csv" onChange={(e) => choose(e.target.files?.[0])} /></label>
      {preview && preview.errors.length > 0 && (
        <div role="alert" className="error">
          <p>Nothing was changed. Correct these rows and choose the file again:</p>
          <ul>{preview.errors.slice(0, 50).map((e, i) => <li key={i}>Row {e.row}: {e.message}</li>)}</ul>
          {preview.errors.length > 50 && <p>And {preview.errors.length - 50} more.</p>}
        </div>
      )}
      {preview && preview.errors.length === 0 && (
        <div className="space-y-3">
          <p role="status">This will add {preview.added}, change {preview.updated} and mark {preview.deactivated} as left.</p>
          {preview.needsConfirmation && (
            <label className="flex gap-2"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
              More than one in five employees would be marked as left. The list is complete, and they really left.</label>
          )}
          <button className="button" disabled={busy || (preview.needsConfirmation && !confirmed)} onClick={save}>Save this list</button>
        </div>
      )}
      {message.error && <p role="alert" className="error">{message.error}</p>}
      {message.done && <p role="status">{message.done}</p>}
    </section>
  );
}
