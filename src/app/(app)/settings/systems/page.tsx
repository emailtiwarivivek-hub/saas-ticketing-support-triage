import { requireMember } from "../../../../auth/session";
import { listSystems } from "../../../../core/directory";
import { employees } from "../../../../db/schema";
import { withTenant } from "../../../../db/tenant";
import { eq } from "drizzle-orm";
import { SystemForm } from "./system-form";

export default async function Systems() {
  const me = await requireMember();
  const canManage = me.role !== "member";
  const { systems, people } = await withTenant(me.orgId, async (tx) => ({
    systems: await listSystems(tx, me.orgId),
    people: await tx.select({ id: employees.id, email: employees.email, active: employees.active }).from(employees).where(eq(employees.orgId, me.orgId)),
  }));
  const owner = (id: string | null) => people.find((p) => p.id === id);
  return (
    <main className="mx-auto max-w-2xl space-y-6 p-6">
      <h1 className="text-2xl font-semibold">Systems</h1>
      <p>Employees can ask for access to these. Their manager must approve. For a sensitive system its owner must approve too, and both must sign in to do it.</p>
      <ul className="divide-y divide-neutral-300">
        {systems.map((s) => {
          const o = owner(s.ownerEmployeeId);
          return (
            <li key={s.id} className="space-y-1 py-3 wrap-anywhere">
              <p><strong>{s.name}</strong>{s.sensitivity === "sensitive" && ", sensitive"}</p>
              <p className="text-sm">Access levels: {s.accessLevels.join(", ")}. {o ? `Owner: ${o.email}${o.active ? "" : ", who has left"}.` : "No owner."}</p>
              {canManage && <details><summary>Change</summary>
                <SystemForm id={s.id} name={s.name} owner={o?.email ?? ""} sensitive={s.sensitivity === "sensitive"} levels={s.accessLevels.join(", ")} /></details>}
            </li>
          );
        })}
      </ul>
      {systems.length === 0 && <p>Nothing here yet. Until then, people handle access requests by themselves.</p>}
      {canManage && <section className="space-y-3"><h2 className="text-lg font-semibold">Add a system</h2><SystemForm key={systems.length} name="" owner="" sensitive={false} levels="" /></section>}
    </main>
  );
}
