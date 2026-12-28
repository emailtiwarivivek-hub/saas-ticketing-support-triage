import { asc, eq } from "drizzle-orm";
import { requireMember } from "../../../auth/session";
import { knowledgeDocs } from "../../../db/schema";
import { withTenant } from "../../../db/tenant";
import { AutoRefresh, LocalTime } from "../live";
import { AddKnowledge, DocButtons } from "./forms";

const STATUS = { pending: "Reading", ready: "Ready", failed: "Failed" };

export default async function Knowledge() {
  const me = await requireMember();
  const canManage = me.role !== "member";
  const { id, title, source, origin, status, error, refreshedAt } = knowledgeDocs;
  const docs = await withTenant(me.orgId, (tx) => tx.select({ id, title, source, origin, status, error, refreshedAt })
    .from(knowledgeDocs).where(eq(knowledgeDocs.orgId, me.orgId)).orderBy(asc(title)));
  return (
    <main className="mx-auto max-w-3xl space-y-6 p-6">
      <AutoRefresh />
      <h1 className="text-2xl font-semibold">Knowledge</h1>
      <p>Suggested replies use only what is here. Add only what customers may see.</p>
      {canManage && <AddKnowledge />}
      <ul className="divide-y divide-neutral-300">
        {docs.map((d) => (
          <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <span className="min-w-0 wrap-anywhere">
              {d.title}<br />
              <span className={`text-sm ${d.status === "failed" ? "error" : "opacity-75"}`}>
                {STATUS[d.status]}{d.error && `: ${d.error}`}
                {d.refreshedAt && <> · Last read <LocalTime iso={d.refreshedAt.toISOString()} /></>}
              </span>
            </span>
            {canManage && <DocButtons docId={d.id} title={d.title} url={d.source === "url" ? d.origin : null} />}
          </li>
        ))}
      </ul>
      {docs.length === 0 && <p>Nothing here yet.</p>}
    </main>
  );
}
