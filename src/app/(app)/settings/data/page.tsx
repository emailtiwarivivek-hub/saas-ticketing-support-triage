import { getOrg } from "../../../../auth/orgs";
import { requireMember } from "../../../../auth/session";
import { getRetention, RETENTION_MONTHS } from "../../../../core/retention";
import { withTenant } from "../../../../db/tenant";
import { setRetentionAction } from "./actions";
import { DeleteOrg, EraseCustomer } from "./forms";

export default async function Data() {
  const me = await requireMember();
  const months = await withTenant(me.orgId, (tx) => getRetention(tx, me.orgId));
  const org = await getOrg(me.orgId);
  const heading = <h1 className="text-2xl font-semibold">Data</h1>;
  if (me.role === "member") return (
    <main className="mx-auto max-w-2xl space-y-6 p-6">{heading}<p>Solved tickets are erased after {months} months. Only admins can change this, or export and erase data.</p></main>
  );
  return (
    <main className="mx-auto max-w-2xl space-y-8 p-6">
      {heading}
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Keep solved tickets for</h2>
        <form action={setRetentionAction} className="flex items-end gap-3">
          <label className="block grow">Period
            <select key={months} name="months" className="field" defaultValue={months}>{RETENTION_MONTHS.map((m) => <option key={m} value={m}>{m} months</option>)}</select>
          </label>
          <button className="button">Save period</button>
        </form>
        <p>After that, the text of a solved ticket is erased for good, once a day. Counts under Results stay.</p>
      </section>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Export</h2>
        <p>Everything stored for your organisation, one JSON record per line. It holds personal data, so keep the file safe.</p>
        <p><a className="link" href="/api/export" download>Download all data</a></p>
      </section>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Erase a customer</h2>
        <p>Removes their name, address, messages and files. Ticket numbers, dates and results stay without personal data. Backups keep a copy until they expire. Google and Postmark keep data under their own terms.</p>
        <EraseCustomer />
      </section>
      {me.role === "owner" && org && (
        <section>
          <details><summary>Delete this organisation</summary><DeleteOrg name={org.name} /></details>
        </section>
      )}
    </main>
  );
}
