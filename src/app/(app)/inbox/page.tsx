import Link from "next/link";
import { getOrg } from "../../../auth/orgs";
import { requireMember } from "../../../auth/session";
import { dueText } from "../../../core/due";
import { listTickets } from "../../../core/queries";
import { STATUSES } from "../../../core/types";
import { withTenant } from "../../../db/tenant";
import { env } from "../../../env";
import { AutoRefresh } from "../live";

const VIEWS = [["mine", "Mine"], ["unassigned", "Unassigned"], ["all", "All"]] as const;

export default async function Inbox({ searchParams }: PageProps<"/inbox">) {
  const me = await requireMember();
  const q = await searchParams;
  const view = VIEWS.find(([v]) => v === q.view)?.[0] ?? "all";
  const status = STATUSES.find((s) => s === q.status);
  const cursor = typeof q.cursor === "string" ? q.cursor : undefined;
  const { items, nextCursor } = await withTenant(me.orgId, (tx) =>
    listTickets(tx, me.orgId, { view, status, cursor, userId: me.userId }));
  const org = await getOrg(me.orgId);
  const now = new Date();
  const link = (change: Record<string, string | undefined>) => {
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries({ view, status, ...change })) if (value) query.set(name, value);
    return `/inbox?${query}`;
  };

  return (
    <main className="mx-auto max-w-5xl space-y-4 p-6">
      <AutoRefresh />
      <h1 className="text-2xl font-semibold">Inbox</h1>
      <div className="flex flex-wrap gap-x-8 gap-y-2">
        <nav aria-label="Assignment" className="flex gap-3">
          {VIEWS.map(([v, label]) => (
            <Link key={v} href={link({ view: v })} aria-current={v === view ? "page" : undefined}
              className={v === view ? "font-semibold underline" : ""}>{label}</Link>
          ))}
        </nav>
        <nav aria-label="Status" className="flex gap-3">
          {[undefined, ...STATUSES].map((s) => (
            <Link key={s ?? "any"} href={link({ status: s })} aria-current={s === status ? "page" : undefined}
              className={`capitalize ${s === status ? "font-semibold underline" : ""}`}>{s ?? "Any status"}</Link>
          ))}
        </nav>
      </div>
      {items.length === 0 ? (
        <p>No tickets here. Customers can write to <strong>{org?.slug}@{env.INBOUND_DOMAIN}</strong>, or use <Link className="link" href={`/form/${org?.slug}`}>your contact form</Link>. Their messages appear as tickets.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead><tr className="border-b border-neutral-400">
              {["Ticket", "Customer", "Status", "Priority", "Due"].map((h) => <th key={h} scope="col" className="py-2 pr-4 font-medium">{h}</th>)}
            </tr></thead>
            <tbody>
              {items.map((t) => (
                <tr key={t.number} className="border-b border-neutral-300">
                  <td className="py-3 pr-4"><Link className="link" href={`/tickets/${t.number}`}>#{t.number} {t.subject}</Link>
                    {t.source === "zendesk" && <span className="block text-sm opacity-75">Zendesk</span>}
                    {t.aiState && <span className="block text-sm opacity-75">AI unavailable</span>}</td>
                  <td className="pr-4">{t.contactName}<br /><span className="text-sm opacity-75">{t.contactEmail}</span></td>
                  <td className="pr-4 capitalize">{t.status}</td>
                  <td className="pr-4 capitalize">{t.priority}</td>
                  <td className={t.dueAt && t.dueAt <= now ? "error font-medium" : ""}>{dueText(t.dueKind, t.dueAt, now)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {nextCursor && <Link className="link" href={link({ cursor: nextCursor })}>Next page</Link>}
    </main>
  );
}
