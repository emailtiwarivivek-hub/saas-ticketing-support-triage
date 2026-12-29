import { notFound } from "next/navigation";
import { listMembers } from "../../../../auth/orgs";
import { requireMember } from "../../../../auth/session";
import { listSystems } from "../../../../core/directory";
import { getPack } from "../../../../core/pack";
import { getTicket, type TicketDetail } from "../../../../core/queries";
import { withTenant } from "../../../../db/tenant";
import { typeLabel } from "../../../../packs/registry";
import { REASON_LABELS } from "../../../../packs/types";
import { AutoRefresh, LocalTime } from "../../live";
import { AccessPanel } from "./access-panel";
import { Brief } from "./draft-panel";
import { SendAgain, TicketControls } from "./controls";
import { ProposalCard } from "./proposal-card";
import { ReplyForm } from "./reply-form";

const DELIVERY = { none: "", queued: "Waiting to send", sending: "Sending", sent: "Sent", failed: "", unknown: "" };

const ORDER = {
  confirmed: "The shopper confirmed that it is theirs.", asked: "We sent a link to the address on the order. Nobody has confirmed it yet. Do not share anything about it.",
  denied: "The owner of this order says that they did not write this. Do not share anything about it.",
};
const RESOLUTION = {
  awaiting: "Solved. We asked the customer to confirm.", confirmed: "Solved, and the customer confirmed it.",
  unconfirmed: "Solved, but the customer has not confirmed it.", reopened: "Was solved, then came back.",
};

export default async function Ticket({ params }: PageProps<"/tickets/[number]">) {
  const me = await requireMember();
  const { number } = await params;
  if (!/^\d{1,9}$/.test(number)) notFound();
  const [ticket, pack, systems] = await withTenant(me.orgId, async (tx) =>
    [await getTicket(tx, me.orgId, Number(number)), await getPack(tx, me.orgId), await listSystems(tx, me.orgId)] as const);
  if (!ticket) notFound();
  const members = await listMembers(me.orgId);
  const author = (m: TicketDetail["messages"][number]) => {
    if (m.kind === "inbound") return m.contactName ?? ticket.contact.name;
    if (m.externalAuthor) return m.externalAuthor;
    if (m.isAutomated) return "Support desk";
    if (!m.authorUserId) return "AI agent";
    if (m.authorUserId === me.userId) return "You";
    return members.find((x) => x.userId === m.authorUserId)?.name ?? "Former member";
  };
  const types = pack.ticketTypes.map(({ key, label }) => ({ key, label }));
  // Sorted before the organisation changed what kind of team it is.
  if (ticket.type && !types.some((t) => t.key === ticket.type)) types.push({ key: ticket.type, label: typeLabel(ticket.type) });
  const { requester } = ticket;
  const who = !pack.directory ? null : requester.denied ? "The employee says that they did not write this. Someone may be using their address."
    : !requester.employee ? "This address is not in the list of employees." : !requester.employee.active ? "This person has left the company."
    : requester.state === "verified" ? "The employee confirmed that this is from them." : requester.asked ? "We asked the employee to confirm that this is from them. They have not answered yet."
    : "From an employee's address. Nobody has confirmed that they wrote it.";
  const inZendesk = ticket.source === "zendesk";
  // A ticket from Zendesk can consist of notes only.
  const latest = ticket.messages.findLast((m) => m.kind !== "note");

  return (
    <main className="mx-auto max-w-3xl space-y-6 p-6">
      <AutoRefresh />
      <header className="space-y-3">
        <h1 className="text-2xl font-semibold wrap-anywhere">#{ticket.number} {ticket.subject}</h1>
        <p>{ticket.contact.name}, {ticket.contact.email}</p>
        {who && <p className={requester.state === "unknown" ? "error" : ""}>{who}</p>}
        {ticket.zendeskUrl && <p>From Zendesk. <a className="link" href={ticket.zendeskUrl} target="_blank" rel="noreferrer">Open it there</a></p>}
        {ticket.externalClosed && <p role="status">This ticket is closed or gone in Zendesk, so nothing can be sent. If the customer needs more, start a follow-up in Zendesk.</p>}
        <TicketControls ticketId={ticket.id} status={ticket.status} priority={ticket.priority}
          type={ticket.type} types={types}
          assigneeId={ticket.assigneeId} members={members.map(({ userId, name }) => ({ userId, name }))} />
        {ticket.resolution && <p>{ticket.resolution === "awaiting" && inZendesk ? "Solved. The customer has not confirmed it yet." : RESOLUTION[ticket.resolution]}</p>}
        {ticket.issues.map((i) => (
          <p key={i.id}>Linked to <a className="link" href={i.url} target="_blank" rel="noreferrer">{i.key} {i.title}</a> ({i.state})</p>
        ))}
        {ticket.orders.map((o) => (
          <p key={o.name} className={o.state === "denied" ? "error" : ""}>Order {o.name}. {o.exists ? ORDER[o.state] : "The store has no order with this number. The shopper was not told so."}{o.problem && ` ${o.problem}`}</p>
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
            {inZendesk && m.delivery === "failed" && <p className="error">Not added to Zendesk, because the ticket changed there or could not be reached. Read what is new, then write again.</p>}
            {(m.delivery === "unknown" || (m.delivery === "failed" && !inZendesk)) && <SendAgain messageId={m.id} uncertain={m.delivery === "unknown"} />}
          </li>
        ))}
      </ol>
      {!ticket.draft && latest?.kind === "inbound" && (ticket.brief || ticket.escalationReasons.length > 0) &&
        <Brief brief={ticket.brief} reasons={ticket.escalationReasons.map((r) => REASON_LABELS[r])} />}
      {(ticket.access || (pack.directory && ticket.type === "access_request" && requester.employee?.active)) &&
        <AccessPanel ticketId={ticket.id} access={ticket.access} systems={systems.map(({ id, name, accessLevels }) => ({ id, name, accessLevels }))} />}
      {ticket.proposals.map((p) => <ProposalCard key={p.id} proposal={p} />)}
      {!ticket.externalClosed && latest && <ReplyForm ticketId={ticket.id} latestMessageId={latest.id} draft={ticket.draft} inZendesk={inZendesk} />}
    </main>
  );
}
