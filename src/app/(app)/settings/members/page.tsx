import { listMembers } from "../../../../auth/orgs";
import { requireMember } from "../../../../auth/session";
import { InviteForm, RemoveButton } from "./forms";

export default async function Members() {
  const me = await requireMember();
  const members = await listMembers(me.orgId);
  const canManage = me.role !== "member";
  return (
    <main className="mx-auto max-w-2xl space-y-6 p-6">
      <h1 className="text-2xl font-semibold">Members</h1>
      <ul className="divide-y divide-neutral-300">
        {members.map((m) => (
          <li key={m.userId} className="flex items-center justify-between py-3">
            <span>{m.name} <span className="opacity-75">{m.email}</span></span>
            {canManage && m.userId !== me.userId && <RemoveButton email={m.email} orgId={me.orgId} />}
          </li>
        ))}
      </ul>
      {canManage && <InviteForm orgId={me.orgId} />}
    </main>
  );
}
