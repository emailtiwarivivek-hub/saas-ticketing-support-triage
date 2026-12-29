import { requireMember } from "../../../../auth/session";
import { countEmployees } from "../../../../core/directory";
import { withTenant } from "../../../../db/tenant";
import { ImportForm } from "./import-form";

export default async function Employees() {
  const me = await requireMember();
  const { active, inactive } = await withTenant(me.orgId, (tx) => countEmployees(tx, me.orgId));
  return (
    <main className="mx-auto max-w-2xl space-y-6 p-6">
      <h1 className="text-2xl font-semibold">Employees</h1>
      <p>{active} active{inactive > 0 && `, ${inactive} who left`}.</p>
      <p>This list decides who may read internal articles and who approves access. Always upload the full list: people who are missing from it are marked as left.</p>
      {me.role === "member" ? <p>Only admins can change the list.</p> : <ImportForm />}
    </main>
  );
}
