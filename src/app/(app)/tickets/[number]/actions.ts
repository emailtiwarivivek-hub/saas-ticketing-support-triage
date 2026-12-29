"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireMember, type Member } from "../../../../auth/session";
import { AccessError, assignApprover, markProvisioned, requestAccess } from "../../../../core/access";
import { decide, linkInstead, PolicyError, retryProposal } from "../../../../core/actions";
import { stopAutoSend } from "../../../../core/auto-send";
import { ConflictError, NotFoundError } from "../../../../core/errors";
import { getPack } from "../../../../core/pack";
import { addNote, discardDraft, replyToTicket, retryDelivery, updateTicket } from "../../../../core/tickets";
import { PRIORITIES, STATUSES } from "../../../../core/types";
import { withTenant, type Tx } from "../../../../db/tenant";

export type ActionResult = { error?: string };

const ticketId = z.uuid();
const bodyText = z.string().max(50_000, "This message is too long.")
  .transform((s) => s.replaceAll("\0", "").toWellFormed().trim()).pipe(z.string().min(1, "Write a message first."));

// Server actions can be called by anyone, so each one checks the session and its input here.
async function run<T>(
  schema: z.ZodType<T>, input: unknown, conflict: string, fn: (tx: Tx, me: Member, input: T) => Promise<unknown>,
): Promise<ActionResult> {
  const me = await requireMember();
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  try {
    await withTenant(me.orgId, (tx) => fn(tx, me, parsed.data));
  } catch (e) {
    if (e instanceof ConflictError) { revalidatePath("/tickets/[number]", "page"); return { error: conflict }; }
    if (e instanceof NotFoundError || e instanceof PolicyError || e instanceof AccessError) return { error: e.message };
    throw e;
  }
  revalidatePath("/tickets/[number]", "page");
  return {};
}

export async function sendReplyAction(input: {
  ticketId: string; bodyText: string; lastSeenMessageId: string; draftId?: string; aiNotice?: boolean;
}) {
  return run(z.object({ ticketId, bodyText, lastSeenMessageId: z.uuid(), draftId: z.uuid().optional(), aiNotice: z.boolean().optional() }), input,
    "The conversation changed while you were writing. Review it, then send again.",
    (tx, me, i) => replyToTicket(tx, me.orgId, { ...i, userId: me.userId, now: new Date() }));
}

export async function addNoteAction(input: { ticketId: string; bodyText: string }) {
  return run(z.object({ ticketId, bodyText }), input, "",
    (tx, me, i) => addNote(tx, me.orgId, { ...i, userId: me.userId, now: new Date() }));
}

export async function updateTicketAction(input: {
  ticketId: string; status?: string; priority?: string; assigneeId?: string | null; type?: string;
}) {
  return run(z.object({
    ticketId, status: z.enum(STATUSES).optional(), priority: z.enum(PRIORITIES).optional(),
    assigneeId: z.string().min(1).nullable().optional(), type: z.string().optional(),
  }), input, "", async (tx, me, { ticketId, ...change }) => {
    if (change.type !== undefined && !(await getPack(tx, me.orgId)).ticketTypes.some((t) => t.key === change.type)) throw new NotFoundError("Type");
    await updateTicket(tx, me.orgId, ticketId, change, { type: "user", id: me.userId }, new Date());
  });
}

export async function discardDraftAction(input: { draftId: string }) {
  return run(z.object({ draftId: z.uuid() }), input, "This draft is no longer open.",
    (tx, me, i) => discardDraft(tx, me.orgId, i.draftId, me.userId));
}

export async function stopAutoSendAction(input: { draftId: string }) {
  return run(z.object({ draftId: z.uuid() }), input, "This reply was already sent or stopped.",
    (tx, me, i) => stopAutoSend(tx, me.orgId, i.draftId, me.userId));
}

const DECIDED = "Someone has already decided this.";

export async function decideAction(input: { proposalId: string; decision: "approve" | "reject"; paramsHash: string }) {
  return run(z.object({ proposalId: z.uuid(), decision: z.enum(["approve", "reject"]), paramsHash: z.string() }), input, DECIDED,
    (tx, me, i) => decide(tx, me.orgId, i.proposalId, me, i.decision, i.paramsHash));
}

export async function linkInsteadAction(input: { proposalId: string; externalId: string }) {
  return run(z.object({ proposalId: z.uuid(), externalId: z.string() }), input, DECIDED,
    (tx, me, i) => linkInstead(tx, me.orgId, i.proposalId, me, i.externalId));
}

export async function retryProposalAction(input: { proposalId: string }) {
  return run(z.object({ proposalId: z.uuid() }), input, "This is already being tried again.",
    (tx, me, i) => retryProposal(tx, me.orgId, i.proposalId, me));
}

const ACCESS_CHANGED = "This request changed meanwhile. Check it, then try again.";

export async function requestAccessAction(input: { ticketId: string; systemId: string; level: string; reason: string; expiresOn: string | null }) {
  return run(z.object({ ticketId, systemId: z.uuid("Choose the access."), level: z.string(), reason: z.string().max(1000), expiresOn: z.iso.date().nullable() }), input, ACCESS_CHANGED,
    async (tx, me, { ticketId, ...details }) => {
      if (!await requestAccess(tx, me.orgId, ticketId, null, details, { type: "user", id: me.userId }, new Date())) throw new AccessError("This is already requested.");
    });
}

export async function assignApproverAction(input: { requestId: string; email: string }) {
  return run(z.object({ requestId: z.uuid(), email: z.string().max(320) }), input, ACCESS_CHANGED,
    (tx, me, i) => assignApprover(tx, me.orgId, i.requestId, i.email, me, new Date()));
}

export async function provisionAction(input: { requestId: string; note: string }) {
  return run(z.object({ requestId: z.uuid(), note: z.string().max(1000).transform((s) => s.replaceAll("\0", "")) }), input, ACCESS_CHANGED,
    (tx, me, i) => markProvisioned(tx, me.orgId, i.requestId, me, i.note, new Date()));
}

export async function retryDeliveryAction(input: { messageId: string }) {
  return run(z.object({ messageId: z.uuid() }), input, "This reply is already being sent.",
    (tx, me, i) => retryDelivery(tx, me.orgId, i.messageId, me.userId));
}
