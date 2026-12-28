import { and, eq, inArray, isNotNull, lt } from "drizzle-orm";
import { ConnectionLostError, ServiceRejectedError, TicketClosedError } from "../connectors/errors";
import { getHelpdesk, type Helpdesk } from "../connectors/helpdesk";
import { deliver } from "../core/deliver";
import { ConflictError } from "../core/errors";
import { withQuestionLink } from "../core/resolution";
import { drafts, messages, tickets, type Delivery } from "../db/schema";
import { withTenant, type Tx } from "../db/tenant";
import { enqueue, type Jobs } from "./queue";

const EARLIER_MS = 5_000;

/** Sends one message, or only our new status, to the system that owns the ticket. */
export async function writeBack({ orgId, ticketId, messageId }: Jobs["write-back"], lastAttempt = false): Promise<void> {
  const connected = await getHelpdesk(orgId);
  const thisTicket = and(eq(tickets.orgId, orgId), eq(tickets.id, ticketId));
  const [ticket] = await withTenant(orgId, (tx) => tx.select().from(tickets).where(thisTicket));
  if (!ticket?.externalId || ticket.erasedAt) return;
  const ours = connected?.helpdesk.connectionId === ticket.connectionId ? connected!.helpdesk : null;
  await (messageId ? sendMessage(ours, ticket, messageId, lastAttempt) : sendStatus(ours, ticket));
}

type Ticket = typeof tickets.$inferSelect;

async function sendMessage(helpdesk: Helpdesk | null, ticket: Ticket, messageId: string, lastAttempt: boolean): Promise<void> {
  const { orgId, id: ticketId } = ticket, externalId = ticket.externalId!;
  const inTicket = and(eq(messages.orgId, orgId), eq(messages.ticketId, ticketId)), thisMessage = and(inTicket, eq(messages.id, messageId));
  const work = await withTenant(orgId, async (tx) => {
    const [m] = await tx.select().from(messages).where(thisMessage).for("update");
    if (m?.delivery !== "queued" && m?.delivery !== "sending") return null;
    // In the order they were written, because each one is checked against everything before it.
    const earlier = await tx.select({ id: messages.id }).from(messages).where(and(inTicket, lt(messages.seq, m.seq), inArray(messages.delivery, ["queued", "sending"]))).limit(1);
    if (earlier.length) { await deliver(tx, ticket, messageId, new Date(Date.now() + EARLIER_MS)); return null; }
    await tx.update(messages).set({ delivery: "sending" }).where(thisMessage);
    const read = await tx.select({ id: messages.externalId }).from(messages).where(and(inTicket, lt(messages.seq, m.seq), isNotNull(messages.externalId)));
    return { isPublic: m.kind === "reply", body: await withQuestionLink(tx, orgId, messageId, m.bodyText), known: new Set(read.map((r) => r.id!)) };
  });
  if (!work) return;
  const finish = (set: { delivery: Delivery; externalId?: string }, also?: (tx: Tx) => Promise<unknown>) => withTenant(orgId, async (tx) => {
    const [mine] = await tx.update(messages).set(set).where(and(thisMessage, eq(messages.delivery, "sending"))).returning({ id: messages.id });
    if (mine) await also?.(tx);
  });
  if (!helpdesk) return finish({ delivery: "failed" }, (tx) => giveUpStatus(tx, ticket));

  const status = ticket.statusFrom && work.isPublic ? { from: ticket.statusFrom, to: ticket.status } : undefined;
  try {
    // An earlier attempt may have arrived although we never heard back.
    const commentId = (await helpdesk.ownComments(externalId)).get(messageId)
      ?? (await helpdesk.addComment(externalId, { body: work.body, public: work.isPublic, idempotencyKey: messageId, ...(work.isPublic && { known: work.known }), status })).commentId;
    await finish({ delivery: "sent", externalId: commentId }, async (tx) => { if (status) await settleStatus(tx, ticket); });
  } catch (e) {
    if (e instanceof ConflictError || e instanceof ServiceRejectedError || e instanceof ConnectionLostError)
      return finish({ delivery: "failed" }, async (tx) => {
        // The answer no longer fits. Reading the ticket again brings what is new, and a new draft if a customer wrote.
        await tx.update(drafts).set({ status: "superseded", sentMessageId: null }).where(and(eq(drafts.orgId, orgId), eq(drafts.sentMessageId, messageId)));
        if (work.isPublic) await giveUpStatus(tx, ticket);
      });
    // Left as "sending", so the next attempt looks for it first.
    if (lastAttempt) return finish({ delivery: "unknown" });
    throw e;
  }
}

async function sendStatus(helpdesk: Helpdesk | null, ticket: Ticket): Promise<void> {
  const { orgId, statusFrom: from, status: to } = ticket, externalId = ticket.externalId!;
  if (!from) return;
  if (!helpdesk) return withTenant(orgId, (tx) => giveUpStatus(tx, ticket));
  try {
    const done = await helpdesk.setStatus(externalId, { from, to });
    await withTenant(orgId, (tx) => (done ? settleStatus : giveUpStatus)(tx, ticket));
  } catch (e) {
    if (e instanceof TicketClosedError && to === "open") await helpdesk.openFollowUp(externalId, "The problem in the earlier ticket is not solved. This ticket continues it.");
    else if (!(e instanceof ServiceRejectedError || e instanceof ConnectionLostError)) throw e;
    await withTenant(orgId, (tx) => giveUpStatus(tx, ticket));
  }
}

/** Unless someone chose another status meanwhile. That one has its own job. */
async function settleStatus(tx: Tx, t: Ticket): Promise<void> {
  await tx.update(tickets).set({ statusFrom: null }).where(and(eq(tickets.orgId, t.orgId), eq(tickets.id, t.id), eq(tickets.status, t.status)));
}

/** Theirs counts. */
async function giveUpStatus(tx: Tx, t: Ticket): Promise<void> {
  await tx.update(tickets).set({ statusFrom: null }).where(and(eq(tickets.orgId, t.orgId), eq(tickets.id, t.id)));
  await enqueue(tx, "sync-ticket", { orgId: t.orgId, externalId: t.externalId! });
}
