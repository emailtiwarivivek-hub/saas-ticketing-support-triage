import { createHmac } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { addLookup, takeLookup } from "../db/org-lookup";
import { connections, drafts, messages, resolutions, tickets, type Evidence, type ResolutionState } from "../db/schema";
import type { Tx } from "../db/tenant";
import { env } from "../env";
import { enqueue } from "../worker/queue";
import { getMode } from "./autonomy";
import { deliver } from "./deliver";
import { audit } from "./audit";
import { QUESTION } from "./fix-message";

const DAY = 86_400_000, SETTLE_AFTER = 7 * DAY, LINK_LASTS = 30 * DAY;
export type ResolutionEvent = "customer_yes" | "customer_no" | "customer_message" | "system_proof" | "timeout";

/** Silence only ever becomes "unconfirmed". */
export function nextResolution(from: ResolutionState, event: ResolutionEvent): { state: ResolutionState; evidence: Evidence | null } | null {
  if (from === "reopened") return null;
  switch (event) {
    case "customer_no": return { state: "reopened", evidence: null };
    case "timeout": return from === "awaiting" ? { state: "unconfirmed", evidence: null } : null;
    case "customer_yes": return from === "confirmed" ? null : { state: "confirmed", evidence: "customer_link" };
    case "customer_message": return from === "confirmed" ? null : { state: "confirmed", evidence: "customer_message" };
    case "system_proof": return from === "confirmed" ? null : { state: "confirmed", evidence: "system" };
  }
}

export async function latestResolution(tx: Tx, orgId: string, ticketId: string) {
  const [row] = await tx.select().from(resolutions).where(and(eq(resolutions.orgId, orgId), eq(resolutions.ticketId, ticketId)))
    .orderBy(desc(resolutions.seq)).limit(1);
  return row ?? null;
}

/** Applies what happened to the newest resolution. The caller holds the ticket's lock. */
export async function recordResolution(tx: Tx, orgId: string, ticketId: string, event: ResolutionEvent, now: Date): Promise<ResolutionState | null> {
  const row = await latestResolution(tx, orgId, ticketId);
  const next = row && nextResolution(row.state, event);
  if (!next) return row?.state ?? null;
  await tx.update(resolutions).set({ ...next, settledAt: now }).where(and(eq(resolutions.orgId, orgId), eq(resolutions.id, row.id)));
  await audit(tx, orgId, ticketId, { type: "system", id: null }, "resolution.changed", { from: row.state, to: next.state, event });
  return next.state;
}

/** Starts a new resolution when a ticket is solved, and asks the customer about it once. */
export async function startResolution(tx: Tx, orgId: string, ticketId: string, now: Date, askedIn?: string): Promise<void> {
  // Solved again before anyone answered: the earlier one stays unconfirmed.
  await recordResolution(tx, orgId, ticketId, "timeout", now);
  const [{ ticket, settings }] = await tx.select({ ticket: tickets, settings: connections.settings }).from(tickets)
    .leftJoin(connections, and(eq(connections.orgId, tickets.orgId), eq(connections.id, tickets.connectionId))).where(and(eq(tickets.orgId, orgId), eq(tickets.id, ticketId)));
  const [lastReply] = await tx.select({ draftId: drafts.id, author: messages.authorUserId }).from(messages)
    .leftJoin(drafts, and(eq(drafts.orgId, messages.orgId), eq(drafts.sentMessageId, messages.id)))
    .where(and(eq(messages.orgId, orgId), eq(messages.ticketId, ticketId), eq(messages.kind, "reply"), eq(messages.isAutomated, false)))
    .orderBy(desc(messages.seq)).limit(1);
  let requestMessageId = askedIn ?? null;
  // In shadow mode nothing goes to the other system by itself, and its team may already send a survey.
  const mayAsk = ticket.source === "native" || (settings?.askWhenSolved !== false && await getMode(tx, orgId, ticket.type) !== "shadow");
  // Without a reply there is nothing to ask about, for example when spam is closed.
  if (!askedIn && ticket.firstRespondedAt && mayAsk) {
    const [message] = await tx.insert(messages).values({
      orgId, ticketId, kind: "reply", bodyText: QUESTION, isAutomated: true, delivery: "queued", createdAt: now }).returning({ id: messages.id });
    requestMessageId = message.id;
    await deliver(tx, ticket, message.id);
  }
  const [{ id }] = await tx.insert(resolutions).values({
    orgId, ticketId, handledBy: !lastReply?.draftId ? "human" : lastReply.author ? "ai_assisted" : "ai_auto", solvedAt: now, requestMessageId }).returning({ id: resolutions.id });
  if (requestMessageId) await addLookup(tx, orgId, "resolution_link", tokenFor(id), id, new Date(now.getTime() + LINK_LASTS));
  await enqueue(tx, "settle-resolution", { orgId, ticketId, resolutionId: id }, { startAfter: new Date(now.getTime() + SETTLE_AFTER) });
}

// Made from a secret rather than stored, so that sending a message again uses the same link and no table holds it.
const tokenFor = (resolutionId: string) => createHmac("sha256", env.BETTER_AUTH_SECRET).update(`resolution:${resolutionId}`).digest("hex");

/** Makes a customer's answer link stop working. */
export const forgetLink = (tx: Tx, resolutionId: string) => takeLookup(tx, "resolution_link", tokenFor(resolutionId));

/** Adds the answer link to a message that asks the question. */
export async function withQuestionLink(tx: Tx, orgId: string, messageId: string, text: string): Promise<string> {
  const [row] = await tx.select({ id: resolutions.id }).from(resolutions)
    .where(and(eq(resolutions.orgId, orgId), eq(resolutions.requestMessageId, messageId)));
  return row ? `${text}\n\nAnswer yes or no here:\n${new URL(`/resolved/${tokenFor(row.id)}`, env.APP_URL).href}` : text;
}

/** Worth checking whether it says anything besides thanks. Wide, because the check decides. */
export function mayBeThanks(text: string): boolean {
  const own = text.replace(/^\s*>.*$/gm, "").trim();
  return own.length <= 300 && /\b(thanks?|thank you|thx|ty|cheers|great|perfect|awesome|works|working|solved|fixed|danke|merci|gracias|obrigad[oa]|grazie)\b|👍|🙏/iu.test(own);
}
