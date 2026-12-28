import { requireMember } from "../../../auth/session";
import { listFixes } from "../../../core/fix-updates";
import { withTenant } from "../../../db/tenant";
import { AutoRefresh } from "../live";
import { FixCard } from "./fix-card";

export default async function Fixes() {
  const me = await requireMember();
  const fixes = await withTenant(me.orgId, (tx) => listFixes(tx, me.orgId));
  return (
    <main className="mx-auto max-w-3xl space-y-6 p-6">
      <AutoRefresh />
      <h1 className="text-2xl font-semibold">Fixes ready to announce</h1>
      {!fixes.length && <p>Nothing to announce. When a linked issue is completed in Linear, its customers appear here.</p>}
      {fixes.map((f) => <FixCard key={f.id} fix={f} />)}
    </main>
  );
}
