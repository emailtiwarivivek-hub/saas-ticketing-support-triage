import { notFound } from "next/navigation";
import { listMembers } from "../../../../auth/orgs";
import { requireMember } from "../../../../auth/session";
import { getTicket, type TicketDetail } from "../../../../core/queries";
import { withTenant } from "../../../../db/tenant";
import { defaultPack } from "../../../../packs/registry";
import { REASON_LABELS } from "../../../../packs/types";
import { AutoRefresh, LocalTime } from "../../live";
import { Brief } from "./draft-panel";
import { SendAgain, TicketControls } from "./controls";
import { ProposalCard } from "./proposal-card";
import { ReplyForm } from "./reply-form";

const DELIVERY = { none: "", queued: "Waiting to send", sending: "Sending", sent: "Sent", failed: "", unknown: "" };

const RESOLUTION = {
  awaiting: "Solved. We asked the customer to confirm.", confirmed: "Solved, and the customer confirmed it.",
  unconfirmed: "Solved, but the customer has not confirmed it.", reopened: "Was solved, then came back.",
};

export default async function Ticket({ params }: PageProps<"/tickets/[number]">) {
  const me = await requireMember();
  const { number } = await params;
  if (!/^\d{1,9}$/.test(number)) notFound();
  const ticket = await withTenant(me.orgId, (tx) => getTicket(tx, me.orgId, Number(number)));
  if (!ticket) notFound();
  const members = await listMembers(me.orgId);
  const author = (m: TicketDetail["messages"][number]) => {
    if (m.kind === "inbound") return m.contactName ?? ticket.contact.name;
    if (m.isAutomated) return "Support desk";
    if (!m.authorUserId) return "AI agent";
    if (m.authorUserId === me.userId) return "You";
    return members.find((x) => x.userId === m.authorUserId)?.name ?? "Former member";
  };
  const latest = ticket.messages.findLast((m) => m.kind !== "note")!;

  return (
    <main className="mx-auto max-w-3xl space-y-6 p-6">
      <AutoRefresh />
      <header className="space-y-3">
        <h1 className="text-2xl font-semibold wrap-anywhere">#{ticket.number} {ticket.subject}</h1>
        <p>{ticket.contact.name}, {ticket.contact.email}</p>
        <TicketControls ticketId={ticket.id} status={ticket.status} priority={ticket.priority}
          type={ticket.type} types={defaultPack.ticketTypes.map(({ key, label }) => ({ key, label }))}
          assigneeId={ticket.assigneeId} members={members.map(({ userId, name }) => ({ userId, name }))} />
        {ticket.resolution && <p>{RESOLUTION[ticket.resolution]}</p>}
        {ticket.issues.map((i) => (
          <p key={i.id}>Linked to <a className="link" href={i.url} target="_blank" rel="noreferrer">{i.key} {i.title}</a> ({i.state})</p>
        ))}
        {ticket.aiState && <p role="status">AI unavailable. This ticket will not get a suggested reply for now.</p>}
      </header>
      <ol className="space-y-4" aria-label="Conversation">
        {ticket.messages.map((m) => (
          <li key={m.id} className={`rounded border border-neutral-300 p-4 ${m.kind === "note" ? "note" : ""}`}>
            <p className="flex flex-wrap gap-x-3 text-sm">
              <strong>{author(m)}</strong>
              <LocalTime iso={m.createdAt.toISOString()} />
              {m.kind === "note" && <span>Internal note</span>}
              {m.isAutomated && <span>Automatic message</span>}
              <span>{DELIVERY[m.delivery]}</span>
            </p>
            <p className="mt-2 whitespace-pre-wrap wrap-anywhere">{m.bodyText}</p>
            {m.attachments.length > 0 && (
              <ul className="mt-2 flex flex-wrap gap-3">
                {m.attachments.map((a) => (
                  <li key={a.id}><a className="link" href={`/api/attachments/${a.id}`} download>{a.filename}</a> ({Math.ceil(a.sizeBytes / 1024)} KB)</li>
                ))}
              </ul>
            )}
            {(m.delivery === "failed" || m.delivery === "unknown") && <SendAgain messageId={m.id} uncertain={m.delivery === "unknown"} />}
          </li>
        ))}
      </ol>
      {!ticket.draft && latest.kind === "inbound" && (ticket.brief || ticket.escalationReasons.length > 0) &&
        <Brief brief={ticket.brief} reasons={ticket.escalationReasons.map((r) => REASON_LABELS[r])} />}
      {ticket.proposals.map((p) => <ProposalCard key={p.id} proposal={p} />)}
      <ReplyForm ticketId={ticket.id} latestMessageId={latest.id} draft={ticket.draft} />
    </main>
  );
}
