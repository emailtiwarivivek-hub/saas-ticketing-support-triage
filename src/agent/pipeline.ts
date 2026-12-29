import { and, eq, isNull } from "drizzle-orm";
import { ConnectionLostError, ServiceRejectedError, ServiceUnavailableError } from "../connectors/errors";
import { getTracker, type ExternalIssue } from "../connectors/issue-tracker";
import { getStore } from "../connectors/store";
import { PolicyError, propose } from "../core/actions";
import { planAutoSend } from "../core/auto-send";
import { getMode } from "../core/autonomy";
import { noteForStaff } from "../core/deliver";
import { candidateIssues, hasIssueOrProposal } from "../core/issues";
import { matchIssue } from "./match-issue";
import { escalationReasons } from "../core/escalation";
import { getPack } from "../core/pack";
import { applyTriage, lockTicket } from "../core/tickets";
import { AccessError, requestAccess } from "../core/access";
import { listSystems } from "../core/directory";
import { REMOVED_SECRET } from "../core/mask";
import { askRequester, requesterOf, sendNotice } from "../core/requester";
import { askShopper, readOrderName, resolveOrder } from "../core/shopper";
import { checkSpike } from "../core/spike";
import { readAccess } from "./read-access";
import { readOrder } from "./read-order";
import { accessRequests, drafts, handoffBriefs, knowledgeDocs, messages, tickets, triageResults } from "../db/schema";
import { withTenant, type Tx } from "../db/tenant";
import { env } from "../env";
import type { EscalationReason, Pack, Triage } from "../packs/types";
import { checkDraft } from "./check";
import { GeminiModelClient, ModelOutputError, ModelUnavailableError, type ModelClient } from "./client";
import { loadTicket, type TicketContext } from "./context";
import { writeBrief } from "./handoff";
import { investigate, type Investigation } from "./investigate";
import { triage } from "./triage";
import { agentVersion } from "./version";

type Job = { orgId: string; ticketId: string; messageId: string };
/** Someone wrote, or the ticket was solved, while the agent was working. */
class OutdatedError extends Error { override name = "OutdatedError"; }

const gemini = new GeminiModelClient();

/** Handles one customer message: sorts it, then saves a checked draft or a brief for a teammate. Whether a draft may go out by itself is decided in core/gate.ts. */
export async function runAgent(job: Job, model: ModelClient = gemini): Promise<void> {
  const { orgId, ticketId } = job;
  const { ticket, pack } = await withTenant(orgId, async (tx) => ({ ticket: await current(tx, job), pack: await getPack(tx, orgId) }));
  if (!ticket || await withTenant(orgId, (tx) => isDone(tx, job))) return;
  const client: ModelClient = {
    async create(step, request, ctx) {
      if (!await withTenant(orgId, (tx) => current(tx, job))) throw new OutdatedError();
      return model.create(step, request, ctx);
    },
  };
  try {
    const { reasons, type } = await sort(client, pack, job, ticket);
    let found: Investigation | null = null;
    if (!reasons.length) {
      const allowed = pack.directory ? await forEmployee(client, pack, job, ticket, type) : type === "bug" ? await relateToIssue(client, job, ticket) : await forShopper(client, pack, job, ticket, type);
      // They have to answer first.
      if (allowed === "asked") return;
      if (allowed === "refused") reasons.push(...await escalate(job));
      else found = await orNull(investigate(client, pack, ticket, allowed));
      if (found?.body && await draft(client, pack, job, ticket, found, found.body)) return;
    }
    const brief = await orNull(writeBrief(client, ticket, reasons, found?.sources ?? []));
    await save(job, async (tx) => {
      if (brief) await tx.insert(handoffBriefs).values({ ...job, content: brief }).onConflictDoNothing();
    });
  } catch (e) {
    if (e instanceof OutdatedError) return;
    // The ticket stays in the inbox as usual. The job tries again later.
    if (e instanceof ModelUnavailableError) await setAiState(orgId, ticketId, "unavailable");
    throw e;
  }
}

async function sort(client: ModelClient, pack: Pack, job: Job, ticket: TicketContext): Promise<{ reasons: EscalationReason[]; type?: string }> {
  const { orgId, ticketId, messageId } = job;
  const [done] = await withTenant(orgId, (tx) => tx.select().from(triageResults)
    .where(and(eq(triageResults.orgId, orgId), eq(triageResults.messageId, messageId))));
  if (done?.result) return { reasons: done.escalationReasons as EscalationReason[], type: (done.result as Triage).type };

  const text = [ticket.subject, ...ticket.messages.filter((m) => m.kind === "inbound" && !m.isAutomated).map((m) => m.text)].join("\n");
  const decide = async (result: Triage | null, extra: EscalationReason[] = []) => {
    const kind = pack.ticketTypes.find((t) => t.key === result?.type);
    const who = pack.directory ? await withTenant(orgId, (tx) => requesterOf(tx, orgId, ticketId)) : null;
    // Someone who has left, someone else using an employee's address, or a stranger who asks for more than advice.
    const unverified = who?.state === "unknown" && (who.employee || kind?.identity);
    const reasons = [...new Set([...escalationReasons({ text, triage: result, tier: ticket.tier, pack }), ...(unverified ? ["unverified" as const] : []), ...extra])];
    await save(job, async (tx) => {
      if (who?.employee?.active) await notify(tx, job, [kind?.notice, ticket.messages.find((m) => m.id === messageId)?.text.includes(REMOVED_SECRET) && SECRET_NOTICE]);
      await applyTriage(tx, orgId, ticketId, { type: result?.type, priority: result?.priority, escalated: reasons.length > 0 }, new Date());
      await checkSpike(tx, orgId, pack, result?.type, new Date());
      await tx.insert(triageResults).values({ ...job, result, escalationReasons: reasons }).onConflictDoUpdate({
        target: [triageResults.orgId, triageResults.messageId],
        set: { result, escalationReasons: reasons }, setWhere: isNull(triageResults.result),
      });
    }, false);
    return { reasons, type: result?.type };
  };
  try {
    return await decide(await triage(client, pack, ticket));
  } catch (e) {
    if (e instanceof ModelOutputError) return decide(null, ["low_confidence"]);
    if (e instanceof ModelUnavailableError) await decide(null);
    throw e;
  }
}

const SECRET_NOTICE = "Your message seemed to contain a password or code. We removed it. Please change that password now, and never send one to anybody, also not to IT.";

/** Sends fixed texts, each at most once per ticket. */
async function notify(tx: Tx, { orgId, ticketId }: Job, texts: (string | false | undefined)[]): Promise<void> {
  const ticket = await lockTicket(tx, orgId, ticketId);
  // In shadow mode nothing goes to the other system by itself.
  if (ticket.source !== "native" && await getMode(tx, orgId, ticket.type) === "shadow") return;
  const sent = await tx.select({ text: messages.bodyText }).from(messages).where(and(eq(messages.orgId, orgId), eq(messages.ticketId, ticketId), eq(messages.isAutomated, true)));
  for (const text of texts) if (text && !sent.some((m) => m.text === text)) await sendNotice(tx, ticket, text, new Date());
}

/** What the agent may use for this sender. "asked": we sent a question about who they are or what access they want, and must wait for the answer. */
async function forEmployee(client: ModelClient, pack: Pack, job: Job, ticket: TicketContext, type?: string): Promise<"asked" | { internal: boolean; without?: string[] }> {
  const { orgId, ticketId, messageId } = job;
  const { who, mode, internalDocs, systems } = await withTenant(orgId, async (tx) => ({
    who: await requesterOf(tx, orgId, ticketId), mode: await getMode(tx, orgId, type ?? null), systems: await listSystems(tx, orgId),
    internalDocs: (await tx.select({ id: knowledgeDocs.id }).from(knowledgeDocs).where(and(eq(knowledgeDocs.orgId, orgId), eq(knowledgeDocs.audience, "internal"))).limit(1)).length > 0,
  }));
  if (who.state === "unknown") return { internal: false, without: ["find_similar_tickets", "list_systems"] };
  // In shadow mode nobody receives anything. Drafts are only compared, so they may use everything.
  if (mode === "shadow") return { internal: true };
  if (type === "access_request" && systems.length) {
    const wanted = await orNull(readAccess(client, ticket, systems, new Date()));
    try {
      if (wanted && await save(job, (tx) => requestAccess(tx, orgId, ticketId, messageId, wanted, { type: "system", id: "agent" }, new Date()))) return "asked";
    } catch (e) { if (!(e instanceof AccessError)) throw e; }
    // Something is missing, or they asked about a request that has not changed. Nothing internal is needed to answer that.
    return { internal: who.state === "verified" };
  }
  const identity = pack.ticketTypes.find((t) => t.key === type)?.identity;
  if (who.state === "verified" || !(identity || internalDocs)) return { internal: who.state === "verified" };
  await save(job, async (tx) => { if (!who.asked) await askRequester(tx, orgId, ticketId, new Date()); });
  return "asked";
}

/** What the agent may use for this shopper. "asked": we sent a link to the address on the order. "refused": a person must take over. */
async function forShopper(client: ModelClient, pack: Pack, job: Job, ticket: TicketContext, type?: string): Promise<"asked" | "refused" | { tools?: string[]; without?: string[] }> {
  const need = pack.ticketTypes.find((t) => t.key === type)?.order, { orgId, ticketId } = job, scope = { orgId, ticketId, contactId: ticket.contactId };
  if (!need) return { without: ["get_order"] };
  try {
    const store = await getStore(orgId);
    if (!store) return { without: ["get_order"] };
    const orderName = await orNull(readOrder(client, ticket)), found = await resolveOrder(scope, { orderName }, store);
    if (found.status === "verified") return { tools: ["propose_refund", "propose_return"] };
    // Without a number the agent asks for one. In shadow mode nobody receives anything.
    if (found.status === "choose" || (found.status === "matched" && need === "look") || (found.status === "needs_verification" && !orderName)
      || await withTenant(orgId, (tx) => getMode(tx, orgId, type ?? null)) === "shadow") return {};
    const order = found.status === "matched" ? found.order : (await store.findOrders({ orderName: orderName! }))[0] ?? null;
    const name = orderName ?? readOrderName(order!.name) ?? order!.name;
    const asked = await save(job, (tx) => askShopper(tx, scope, store, name, order, new Date()), false);
    return asked === "refused" ? "refused" : "asked";
  } catch (e) {
    // Without the store the agent can still answer from the articles.
    if (e instanceof ServiceUnavailableError || e instanceof ServiceRejectedError || e instanceof ConnectionLostError) return { without: ["get_order"] };
    throw e;
  }
}

/** Hands the ticket to a person after it was sorted already. */
async function escalate(job: Job): Promise<EscalationReason[]> {
  await save(job, async (tx) => {
    await applyTriage(tx, job.orgId, job.ticketId, { escalated: true }, new Date());
    await tx.update(triageResults).set({ escalationReasons: ["unverified"] }).where(and(eq(triageResults.orgId, job.orgId), eq(triageResults.messageId, job.messageId)));
  }, false);
  return ["unverified"];
}

/** For a bug: proposes linking it to a known issue, or lets the agent propose a new one. Problems with the tracker never stop the draft. */
async function relateToIssue(client: ModelClient, job: Job, ticket: TicketContext): Promise<{ tools: string[]; candidates?: ExternalIssue[] }> {
  const none = { tools: [] }, { orgId, ticketId } = job;
  if (await withTenant(orgId, (tx) => hasIssueOrProposal(tx, orgId, ticketId))) return none;
  try {
    const tracker = await getTracker(orgId);
    if (!tracker) return none;
    const text = [ticket.subject, ticket.messages.findLast((m) => m.kind === "inbound" && !m.isAutomated)?.text].join("\n");
    const candidates = await candidateIssues(orgId, tracker, text);
    const match = candidates.length ? await matchIssue(client, ticket, candidates) : null;
    const issue = candidates.find((c) => c.externalId === match?.externalId);
    if (!match || !issue) return { tools: ["propose_action"], candidates };
    await save(job, (tx) => propose(tx, orgId, ticketId, "link_issue",
      { externalId: issue.externalId, key: issue.key, title: issue.title }, match.reason, candidates), false);
    return none;
  } catch (e) {
    if (e instanceof ServiceUnavailableError || e instanceof ServiceRejectedError || e instanceof ConnectionLostError
      || e instanceof PolicyError || e instanceof ModelOutputError) return none;
    throw e;
  }
}

/** Saves the checked draft. Returns false when it could not be checked. */
async function draft(client: ModelClient, pack: Pack, job: Job, ticket: TicketContext, found: Investigation, body: string): Promise<boolean> {
  // Old replies can be out of date, so they do not count as proof.
  const checks = await orNull(checkDraft(client, ticket, body, found.sources.filter((s) => s.kind !== "similar")));
  if (!checks) return false;
  const label = new Map(found.sources.map((s) => [s.id, s.label]));
  const citations = found.citations.map((c) => ({ ...c, label: label.get(c.chunkId) }));
  await save(job, async (tx) => {
    const ticket = await lockTicket(tx, job.orgId, job.ticketId);
    const [saved] = await tx.insert(drafts).values({
      ...job, body, citations, checks, status: checks.pass ? "ready" : "blocked", ticketType: ticket.type, agentVersion: agentVersion(pack),
    }).onConflictDoNothing().returning({ id: drafts.id });
    if (!saved) return;
    if (checks.pass && await getMode(tx, job.orgId, ticket.type) !== "shadow")
      await noteForStaff(tx, ticket, draftNote(body, [...new Set(citations.map((c) => c.label ?? ""))], ticket.number), new Date());
    await planAutoSend(tx, job.orgId, saved.id, new Date());
  });
  return true;
}

const draftNote = (body: string, sources: string[], number: number) => [
  "Suggested reply. The customer has not received it.", body, sources.length ? `Sources:\n${sources.map((s) => `- ${s}`).join("\n")}` : "",
  `Read, change or send it here:\n${new URL(`/tickets/${number}`, env.APP_URL).href}`].filter(Boolean).join("\n\n");

/** Saves only if the ticket has not moved on. The lock makes a new message wait until this is saved. */
const save = <T>(job: Job, write: (tx: Tx) => Promise<T>, finished = true): Promise<T> => withTenant(job.orgId, async (tx) => {
  await lockTicket(tx, job.orgId, job.ticketId);
  if (!await current(tx, job)) throw new OutdatedError();
  const result = await write(tx);
  if (finished) await tx.update(tickets).set({ aiState: null }).where(and(eq(tickets.orgId, job.orgId), eq(tickets.id, job.ticketId)));
  return result;
});

const setAiState = (orgId: string, ticketId: string, aiState: "unavailable" | null) => withTenant(orgId, (tx) =>
  tx.update(tickets).set({ aiState }).where(and(eq(tickets.orgId, orgId), eq(tickets.id, ticketId))));

/** The ticket, if this message is still the last thing that happened in it. */
async function current(tx: Tx, { orgId, ticketId, messageId }: Job): Promise<TicketContext | null> {
  const ticket = await loadTicket(tx, orgId, ticketId);
  if (!ticket || ticket.status === "solved") return null;
  return ticket.messages.findLast((m) => !m.isAutomated)?.id === messageId ? ticket : null;
}

async function isDone(tx: Tx, { orgId, messageId }: Job): Promise<boolean> {
  for (const table of [drafts, handoffBriefs, accessRequests])
    if ((await tx.select({ id: table.id }).from(table).where(and(eq(table.orgId, orgId), eq(table.messageId, messageId)))).length) return true;
  return false;
}

/** An unusable answer means a person takes over. Other problems still count as failures. */
const orNull = <T>(work: Promise<T>): Promise<T | null> =>
  work.catch((e) => { if (e instanceof ModelOutputError) return null; throw e; });
