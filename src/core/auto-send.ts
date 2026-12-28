import { and, eq, isNotNull, sql } from "drizzle-orm";
import { accounts, contacts, drafts, flags, messages, tickets, triageResults } from "../db/schema";
import { withTenant, type Tx } from "../db/tenant";
import type { Triage } from "../packs/types";
import { enqueue, type Jobs } from "../worker/queue";
import { openProposals } from "./actions";
import { audit } from "./audit";
import { fallBackIfNeeded, lockMode } from "./autonomy";
import { getSpend } from "./budget";
import { ConflictError } from "./errors";
import { gate } from "./gate";
import { getPack } from "./pack";
import { lockTicket, replyToTicket } from "./tickets";

/** Time for a teammate to stop it. */
const DELAY_MS = 120_000;
const SAMPLE_RATE = 0.1, SAMPLES_PER_WEEK = 5;
const agent = { type: "system" as const, id: "agent" };
type Draft = typeof drafts.$inferSelect;
const thisDraft = (orgId: string, id: string) => and(eq(drafts.orgId, orgId), eq(drafts.id, id));

/** Lets a new draft go out by itself after a delay, if every rule allows it. The caller holds the ticket's lock. */
export async function planAutoSend(tx: Tx, orgId: string, draftId: string, now: Date): Promise<void> {
  const [draft] = await tx.select().from(drafts).where(thisDraft(orgId, draftId));
  if (!await mayGo(tx, draft)) return;
  const autoSendAt = new Date(now.getTime() + DELAY_MS);
  await tx.update(drafts).set({ autoSendAt }).where(thisDraft(orgId, draftId));
  await enqueue(tx, "auto-send", { orgId, draftId }, { startAfter: autoSendAt });
}

/** Sends a waiting draft, unless anything has changed since it was planned. */
export async function sendAutomatically({ orgId, draftId }: Jobs["auto-send"], now: Date, random = Math.random): Promise<void> {
  await withTenant(orgId, async (tx) => {
    const waiting = and(thisDraft(orgId, draftId), eq(drafts.status, "ready"), isNotNull(drafts.autoSendAt));
    const [found] = await tx.select({ ticketId: drafts.ticketId }).from(drafts).where(waiting);
    if (!found) return;
    await lockTicket(tx, orgId, found.ticketId);
    // Read again: a customer or teammate may have been first.
    const [draft] = await tx.select().from(drafts).where(waiting);
    if (!draft) return;
    const cancel = () => tx.update(drafts).set({ autoSendAt: null }).where(thisDraft(orgId, draftId));
    if (!await mayGo(tx, draft)) return void await cancel();
    try {
      await replyToTicket(tx, orgId, { ticketId: draft.ticketId, userId: null, bodyText: draft.body, lastSeenMessageId: draft.messageId, draftId, now });
    } catch (e) {
      // Something arrived that did not replace the draft, such as an out-of-office message. A person decides.
      if (e instanceof ConflictError) return void await cancel();
      throw e;
    }
    const { rows: [{ n }] } = await tx.execute<{ n: number }>(sql`select count(*)::int as n from ${drafts} d
      join ${messages} m on m.org_id = d.org_id and m.id = d.sent_message_id
      where d.org_id = ${orgId} and d.sampled and m.created_at > ${now.toISOString()}::timestamptz - interval '7 days'`);
    if (n < SAMPLES_PER_WEEK || random() < SAMPLE_RATE) await tx.update(drafts).set({ sampled: true }).where(thisDraft(orgId, draftId));
  });
}

export async function stopAutoSend(tx: Tx, orgId: string, draftId: string, userId: string): Promise<void> {
  const [draft] = await tx.select({ ticketId: drafts.ticketId }).from(drafts).where(thisDraft(orgId, draftId));
  if (!draft) throw new ConflictError();
  await lockTicket(tx, orgId, draft.ticketId);
  const [stopped] = await tx.update(drafts).set({ autoSendAt: null })
    .where(and(thisDraft(orgId, draftId), eq(drafts.status, "ready"), isNotNull(drafts.autoSendAt))).returning({ id: drafts.id });
  if (!stopped) throw new ConflictError();
  await audit(tx, orgId, draft.ticketId, { type: "user", id: userId }, "auto_reply.stopped", { draftId });
}

async function mayGo(tx: Tx, draft: Draft): Promise<boolean> {
  const { orgId, ticketId, ticketType, messageId } = draft;
  if (!ticketType || (await lockMode(tx, orgId, ticketType))?.mode !== "auto") return false;
  if (await fallBackIfNeeded(tx, orgId, ticketType, draft.agentVersion)) return false;

  const [ticket] = await tx.select({ type: tickets.type, status: tickets.status, tier: accounts.tier }).from(tickets)
    .innerJoin(contacts, and(eq(contacts.orgId, tickets.orgId), eq(contacts.id, tickets.contactId)))
    .leftJoin(accounts, and(eq(accounts.orgId, contacts.orgId), eq(accounts.id, contacts.accountId)))
    .where(and(eq(tickets.orgId, orgId), eq(tickets.id, ticketId)));
  const [sorted] = await tx.select().from(triageResults).where(and(eq(triageResults.orgId, orgId), eq(triageResults.messageId, messageId)));
  const automaticReplies = await tx.$count(messages, and(eq(messages.orgId, orgId), eq(messages.ticketId, ticketId),
    eq(messages.kind, "reply"), eq(messages.isAutomated, false), sql`${messages.authorUserId} is null and ${messages.externalAuthor} is null`));
  const spend = await getSpend(tx, orgId);
  const reasons = gate({
    mode: "auto", canAutoSend: (await getPack(tx, orgId)).ticketTypes.some((t) => t.key === ticketType && t.canAutoSend), typeUnchanged: ticket.type === ticketType,
    triage: (sorted?.result ?? null) as Triage | null, escalationReasons: sorted?.escalationReasons ?? [],
    checksPass: (draft.checks as { pass?: boolean }).pass === true, citations: (draft.citations as unknown[]).length,
    openProposals: (await openProposals(tx, orgId, ticketId)).length, tier: ticket.tier ?? "standard", status: ticket.status,
    automaticReplies, withinBudget: spend.spentUsd < spend.limitUsd, stopped: await tx.$count(flags, eq(flags.name, "auto_send_stopped")) > 0,
  });
  if (reasons.length) await audit(tx, orgId, ticketId, agent, "auto_reply.withheld", { draftId: draft.id, reasons });
  return !reasons.length;
}
