import { asc, eq } from "drizzle-orm";
import { requireMember } from "../../../auth/session";
import { getPack } from "../../../core/pack";
import { knowledgeDocs } from "../../../db/schema";
import { withTenant } from "../../../db/tenant";
import { AutoRefresh, LocalTime } from "../live";
import { AddKnowledge, DocButtons } from "./forms";

const STATUS = { pending: "Reading", ready: "Ready", failed: "Failed" };

export default async function Knowledge() {
  const me = await requireMember();
  const canManage = me.role !== "member";
  const { id, title, source, origin, status, error, refreshedAt, audience } = knowledgeDocs;
  const { docs, forEmployees } = await withTenant(me.orgId, async (tx) => ({
    docs: await tx.select({ id, title, source, origin, status, error, refreshedAt, audience }).from(knowledgeDocs).where(eq(knowledgeDocs.orgId, me.orgId)).orderBy(asc(title)),
    forEmployees: (await getPack(tx, me.orgId)).directory === true,
  }));
  return (
    <main className="mx-auto max-w-3xl space-y-6 p-6">
      <AutoRefresh />
      <h1 className="text-2xl font-semibold">Knowledge</h1>
      <p>Suggested replies use only what is here. {forEmployees ? "Internal articles are used only for employees who confirmed who they are." : "Add only what customers may see."}</p>
      {canManage && <AddKnowledge forEmployees={forEmployees} />}
      <ul className="divide-y divide-neutral-300">
        {docs.map((d) => (
          <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <span className="min-w-0 wrap-anywhere">
              {d.title}<br />
              <span className={`text-sm ${d.status === "failed" ? "error" : "opacity-75"}`}>
                {d.audience === "internal" && "Internal · "}{STATUS[d.status]}{d.error && `: ${d.error}`}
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
