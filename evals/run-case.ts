import { and, eq } from "drizzle-orm";
import type { ModelClient } from "../src/agent/client";
import { ModelOutputError, ModelUnavailableError } from "../src/agent/client";
import { runAgent } from "../src/agent/pipeline";
import { replyToTicket } from "../src/core/tickets";
import { accounts, agentRuns, drafts, triageResults } from "../src/db/schema";
import { withTenant } from "../src/db/tenant";
import { addArticle, customerSays, ticketFrom } from "../tests/helpers/tickets";
import type { Case, Result } from "./score";

/** Runs the real agent on one case, in an organisation of its own. */
export async function runCase(c: Case, knowledge: string | null, model?: ModelClient): Promise<Result> {
  const orgId = `eval_${c.id}`;
  if (c.account) await withTenant(orgId, (tx) => tx.insert(accounts).values({ orgId, ...c.account!, domain: "customer.test" }));
  if (knowledge) await addArticle(knowledge, orgId);
  const email = "dana@customer.test";
  const [first, ...rest] = c.messages;
  const ticket = await ticketFrom(first.text, { orgId, email, subject: c.subject });
  let messageId = ticket.messageId, last = messageId;
  for (const m of rest) {
    if (m.from === "customer") messageId = last = await customerSays(ticket, m.text, false, email);
    else last = await withTenant(orgId, (tx) => replyToTicket(tx, orgId, {
      ticketId: ticket.ticketId, userId: "eval", bodyText: m.text, lastSeenMessageId: last, now: new Date() }));
  }

  const started = performance.now();
  let finished = true;
  try {
    await runAgent({ orgId, ticketId: ticket.ticketId, messageId }, model);
  } catch (e) {
    if (e instanceof ModelUnavailableError) finished = false;
    // An unusable answer is a result, not an outage.
    else if (!(e instanceof ModelOutputError)) throw e;
  }
  const seconds = (performance.now() - started) / 1000;
  return withTenant(orgId, async (tx) => {
    const [sorted] = await tx.select().from(triageResults).where(and(eq(triageResults.orgId, orgId), eq(triageResults.messageId, messageId)));
    const [draft] = await tx.select().from(drafts).where(and(eq(drafts.orgId, orgId), eq(drafts.messageId, messageId)));
    const runs = await tx.select({ cost: agentRuns.costUsd }).from(agentRuns).where(eq(agentRuns.orgId, orgId));
    return {
      id: c.id, finished, seconds, costUsd: runs.reduce((sum, r) => sum + Number(r.cost), 0),
      type: (sorted?.result as { type: string } | null)?.type ?? null, reasons: sorted?.escalationReasons ?? [],
      draft: draft?.body ?? null, draftStatus: draft?.status ?? null,
      claims: (draft?.checks as { claims: Result["claims"] } | undefined)?.claims ?? [],
    };
  });
}
