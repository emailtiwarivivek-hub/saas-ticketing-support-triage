import Link from "next/link";
import { notFound } from "next/navigation";
import { requireMember } from "../../../../auth/session";
import { listMetricTickets, METRICS, type Metric } from "../../../../core/metrics";
import { withTenant } from "../../../../db/tenant";
import { rangeFrom } from "../range";

export default async function MetricTickets({ searchParams }: PageProps<"/results/tickets">) {
  const me = await requireMember();
  const q = await searchParams;
  const metric = (Object.keys(METRICS) as Metric[]).find((m) => m === q.metric);
  if (!metric) notFound();
  const { days, query, ...range } = rangeFrom(q);
  const items = await withTenant(me.orgId, (tx) => listMetricTickets(tx, me.orgId, range, metric));
  return (
    <main className="mx-auto max-w-2xl space-y-4 p-6">
      <h1 className="text-2xl font-semibold">{METRICS[metric]}, last {days} days{range.source === "zendesk" && ", from Zendesk"}{range.source === "native" && ", not from Zendesk"}</h1>
      <Link className="link" href={`/results?${query}`}>Back to results</Link>
      <ul className="divide-y divide-neutral-300">
        {items.map((t) => (
          <li key={t.number} className="py-3 wrap-anywhere">{t.erasedAt ? `#${t.number} (erased)` : <><Link className="link" href={`/tickets/${t.number}`}>#{t.number} {t.subject}</Link> <span className="opacity-75">{t.name}, {t.status}</span></>}</li>
        ))}
      </ul>
    </main>
  );
}
