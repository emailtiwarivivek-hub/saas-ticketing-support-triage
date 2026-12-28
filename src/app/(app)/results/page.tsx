import Link from "next/link";
import { requireMember } from "../../../auth/session";
import { getConnection } from "../../../connectors/connections";
import { getMetrics, METRICS, type Metric } from "../../../core/metrics";
import { withTenant } from "../../../db/tenant";
import { DAYS, rangeFrom } from "./range";

const percent = (n: number) => `${Math.round(n * 100)}%`;
const duration = (minutes: number) => minutes < 90 ? `${Math.round(minutes)} minutes` : minutes < 2880 ? `${(minutes / 60).toFixed(1)} hours` : `${(minutes / 1440).toFixed(1)} days`;

export default async function Results({ searchParams }: PageProps<"/results">) {
  const me = await requireMember();
  const { days, query, ...range } = rangeFrom(await searchParams);
  const m = await withTenant(me.orgId, (tx) => getMetrics(tx, me.orgId, range));
  const sources = [[undefined, "All tickets"], ["native", "Email and form"], ["zendesk", "Zendesk"]] as const;
  const hasZendesk = await getConnection(me.orgId, "zendesk") !== null || range.source !== undefined;
  const rows = (names: Metric[]) => names.map((name) => (
    <tr key={name} className="border-b border-neutral-300">
      <th scope="row" className="py-2 pr-4 text-left font-normal">{METRICS[name]}</th>
      <td className="text-right tabular-nums">{m.counts[name]
        ? <Link className="link" href={`/results/tickets?metric=${name}&${query}`}>{m.counts[name]}</Link> : 0}</td>
    </tr>
  ));
  const table = (title: string, names: Metric[]) => (
    <section className="space-y-2">
      <h2 className="text-lg font-semibold">{title}</h2>
      <table className="w-full"><tbody>{rows(names)}</tbody></table>
    </section>
  );
  const empty = !m.counts.created && !m.counts.solved;
  return (
    <main className="mx-auto max-w-2xl space-y-8 p-6">
      <header className="space-y-3">
        <h1 className="text-2xl font-semibold">Results</h1>
        <nav aria-label="Period" className="flex gap-4">
          {DAYS.map((d) => <Link key={d} href={`/results?days=${d}${range.source ? `&source=${range.source}` : ""}`} aria-current={d === days ? "page" : undefined}
            className={d === days ? "font-semibold underline" : ""}>Last {d} days</Link>)}
        </nav>
        {hasZendesk && <nav aria-label="Source" className="flex gap-4">
          {sources.map(([s, label]) => <Link key={label} href={`/results?days=${days}${s ? `&source=${s}` : ""}`} aria-current={s === range.source ? "page" : undefined}
            className={s === range.source ? "font-semibold underline" : ""}>{label}</Link>)}
        </nav>}
      </header>
      {empty ? <p>No tickets in this period yet. Results appear here once customers write and tickets are solved.</p> : (
        <>
          <section className="space-y-2">
            <h2 className="text-lg font-semibold">Confirmed by the customer</h2>
            {m.confirmedRate === null
              ? <p>No result yet. A solved ticket counts once the customer answers, or after 7 days without an answer.</p>
              : <p><strong className="text-3xl">{percent(m.confirmedRate)}</strong><br />{m.counts.confirmed} of {m.settled} settled tickets. {percent(m.reopenRate!)} came back.</p>}
          </section>
          {table("Solved tickets", ["solved", "confirmed", "unconfirmed", "reopened", "awaiting"])}
          {table("Replies", ["created", "answered"])}
          <p>Typical time to first reply: {m.medianFirstResponseMinutes === null ? "no replies yet" : duration(m.medianFirstResponseMinutes)}</p>
          {table("AI drafts", ["automatic", "unchanged", "edited", "rewritten"])}
          <p>AI cost: ${m.aiCostUsd.toFixed(2)}</p>
        </>
      )}
      <p className="flex flex-wrap gap-4">
        {!empty && <a className="link" href={`/api/results?${query}`} download>Download as CSV</a>}
        {me.role !== "member" && <Link className="link" href="/results/drafts">Compare AI drafts with replies</Link>}
      </p>
    </main>
  );
}
