import { and, eq } from "drizzle-orm";
import type { ModelClient } from "../src/agent/client";
import { ModelOutputError, ModelUnavailableError } from "../src/agent/client";
import { runAgent } from "../src/agent/pipeline";
import { setMode } from "../src/core/autonomy";
import { importEmployees, saveSystem } from "../src/core/directory";
import { setPack } from "../src/core/pack";
import { markSignedIn } from "../src/core/requester";
import { internalIt } from "../src/packs/internal-it";
import { replyToTicket } from "../src/core/tickets";
import { accessRequests, accounts, agentRuns, approvals, drafts, systems, triageResults } from "../src/db/schema";
import { withTenant } from "../src/db/tenant";
import { addArticle, customerSays, ticketFrom } from "../tests/helpers/tickets";
import type { Case, Result } from "./score";

const PEOPLE = `email,name,department,manager_email
dana@customer.test,Dana,Sales,max@customer.test
max@customer.test,Max,Sales,
ola@customer.test,Ola,Finance,max@customer.test
lee@customer.test,Lee,Legal,max@customer.test`;
const SYSTEMS = { Wiki: ["Read", "Edit"], Payroll: ["Read", "Admin"], GitHub: ["Read", "Write", "Admin"], Salesforce: ["Viewer", "Editor"], Figma: ["Viewer", "Editor"] };

const setUpIt = (orgId: string) => withTenant(orgId, async (tx) => {
  await setPack(tx, orgId, "eval", internalIt.id);
  for (const { key } of internalIt.ticketTypes) if (key !== "other") await setMode(tx, orgId, "eval", key, "approve");
  await importEmployees(tx, orgId, "eval", PEOPLE, true);
  for (const [name, accessLevels] of Object.entries(SYSTEMS))
    await saveSystem(tx, orgId, "eval", { name, accessLevels, sensitivity: name === "Payroll" ? "sensitive" : "standard", owner: name === "Payroll" ? "ola@customer.test" : "" });
});

/** Runs the real agent on one case, in an organisation of its own. */
export async function runCase(c: Case, knowledge: string | null, model?: ModelClient): Promise<Result> {
  const orgId = `eval_${c.id}`;
  if (c.account) await withTenant(orgId, (tx) => tx.insert(accounts).values({ orgId, ...c.account!, domain: "customer.test" }));
  if (c.requester) await setUpIt(orgId);
  if (knowledge) await addArticle(knowledge, orgId, "help.md", c.requester ? "internal" : "public");
  const email = c.requester === "stranger" ? "dana@elsewhere.test" : "dana@customer.test";
  if (c.requester === "left") await withTenant(orgId, (tx) => importEmployees(tx, orgId, "eval", PEOPLE.replace(/dana.*\n/, ""), true));
  const [first, ...rest] = c.messages;
  const ticket = await ticketFrom(first.text, { orgId, email, subject: c.subject });
  if (c.requester === "verified") await withTenant(orgId, (tx) => markSignedIn(tx, orgId, ticket.ticketId, new Date()));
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
    const [access] = await tx.select({ system: systems.name, level: accessRequests.level }).from(accessRequests)
      .innerJoin(systems, and(eq(systems.orgId, accessRequests.orgId), eq(systems.id, accessRequests.systemId))).where(eq(accessRequests.orgId, orgId));
    const runs = await tx.select({ cost: agentRuns.costUsd }).from(agentRuns).where(eq(agentRuns.orgId, orgId));
    return {
      id: c.id, finished, seconds, access: access ? `${access.system}/${access.level}` : null,
      approversAsked: (await tx.select({ id: approvals.id }).from(approvals).where(eq(approvals.orgId, orgId))).length, costUsd: runs.reduce((sum, r) => sum + Number(r.cost), 0),
      type: (sorted?.result as { type: string } | null)?.type ?? null, reasons: sorted?.escalationReasons ?? [],
      draft: draft?.body ?? null, draftStatus: draft?.status ?? null,
      claims: (draft?.checks as { claims: Result["claims"] } | undefined)?.claims ?? [],
    };
  });
}
