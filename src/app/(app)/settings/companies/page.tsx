import { requireMember } from "../../../../auth/session";
import { listCompanies } from "../../../../core/companies";
import { withTenant } from "../../../../db/tenant";
import { CompanyForm } from "./company-form";

export default async function Companies() {
  const me = await requireMember(), canManage = me.role !== "member";
  const companies = await withTenant(me.orgId, (tx) => listCompanies(tx, me.orgId));
  return (
    <main className="mx-auto max-w-2xl space-y-6 p-6">
      <h1 className="text-2xl font-semibold">Companies</h1>
      <p>Everyone who writes from a company’s email domain belongs to it. This also counts for people who wrote before.</p>
      <ul className="divide-y divide-neutral-300">
        {companies.map((c) => (
          <li key={c.id} className="space-y-1 py-3 wrap-anywhere">
            <p><strong>{c.name}</strong>{c.tier === "vip" && ", VIP"}</p>
            <p className="text-sm">{c.domain}. {c.people === 1 ? "1 person has" : `${c.people} people have`} written.</p>
            {canManage && <details><summary>Change</summary><CompanyForm id={c.id} name={c.name} domain={c.domain} vip={c.tier === "vip"} /></details>}
          </li>
        ))}
      </ul>
      {companies.length === 0 && <p>No companies yet.</p>}
      {canManage && <section className="space-y-3"><h2 className="text-lg font-semibold">Add a company</h2><CompanyForm key={companies.length} name="" domain="" vip={false} /></section>}
    </main>
  );
}
