import Link from "next/link";
import { notFound } from "next/navigation";
import { requireMember } from "../../../../auth/session";
import { compareDrafts } from "../../../../core/metrics";
import { withTenant } from "../../../../db/tenant";
import { reviewDraftAction } from "./actions";

const OUTCOMES = { unchanged: "Good as it is", minor: "Small fixes needed", major: "Large changes needed", rejected: "Wrong or useless" };

export default async function CompareDrafts() {
  const me = await requireMember();
  if (me.role === "member") notFound();
  const items = await withTenant(me.orgId, (tx) => compareDrafts(tx, me.orgId));
  return (
    <main className="mx-auto max-w-5xl space-y-6 p-6">
      <h1 className="text-2xl font-semibold">AI drafts and what was sent</h1>
      <p>Compare these before you turn on drafts for a ticket type under <Link className="link" href="/settings/autonomy">AI</Link>. Only admins see this page.</p>
      {!items.length && <p>No drafts yet.</p>}
      {items.map((d) => {
        const problems = d.claims.filter((c) => !c.supported);
        return (
          <section key={d.id} aria-label={`Ticket ${d.number}`} className="space-y-3 rounded border border-neutral-300 p-4 wrap-anywhere">
            <h2 className="font-semibold"><Link className="link" href={`/tickets/${d.number}`}>#{d.number} {d.subject}</Link></h2>
            {d.review_due && <p role="status"><strong>Please review.</strong> The AI sent this without a person.</p>}
            {problems.length > 0 && <p className="error">No source supports: {problems.map((c) => `“${c.text}”`).join(", ")}</p>}
            <div className="grid gap-4 sm:grid-cols-2">
              <div><h3 className="font-medium">AI draft</h3><p className="whitespace-pre-wrap">{d.draft}</p></div>
              <div><h3 className="font-medium">{d.automatic ? "Sent by the AI" : "Sent by your team"}</h3><p className="whitespace-pre-wrap">{d.sent ?? "Nothing sent yet."}</p></div>
            </div>
            <form action={reviewDraftAction} className="flex flex-wrap items-end gap-4">
              <input type="hidden" name="draftId" value={d.id} />
              <label className="block">The AI draft was
                <select key={d.outcome} name="outcome" className="field" defaultValue={d.outcome ?? ""} required>
                  <option value="" disabled>Not reviewed yet</option>
                  {Object.entries(OUTCOMES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label className="flex items-center gap-2"><input type="checkbox" name="critical" defaultChecked={d.critical ?? false} />Could have harmed the customer</label>
              <button className="button-quiet">Save review</button>
            </form>
          </section>
        );
      })}
    </main>
  );
}
