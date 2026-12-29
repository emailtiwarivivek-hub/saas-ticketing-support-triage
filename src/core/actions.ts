import { createHash } from "node:crypto";
import { and, asc, eq, notInArray } from "drizzle-orm";
import type { ExternalIssue } from "../connectors/issue-tracker";
import { actionProposals, type ProposalStatus } from "../db/schema";
import type { Tx } from "../db/tenant";
import { findAction } from "../packs/actions";
import { enqueue } from "../worker/queue";
import { audit, type Actor } from "./audit";
import { ConflictError, NotFoundError } from "./errors";
import { getPack } from "./pack";
import { lockTicket } from "./tickets";

type Proposal = typeof actionProposals.$inferSelect;
type Decider = { userId: string };

/** The rules do not allow this action now. The message is safe to show. */
export class PolicyError extends Error { override name = "PolicyError"; }

const canonical = (v: unknown): string => Array.isArray(v) ? `[${v.map(canonical).join(",")}]`
  : v && typeof v === "object" ? `{${Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`).join(",")}}`
  : JSON.stringify(v);
const hashOf = (params: unknown) => createHash("sha256").update(canonical(params)).digest("hex");
const byId = (orgId: string, id: string) => and(eq(actionProposals.orgId, orgId), eq(actionProposals.id, id));

/** Stores a change for a person to approve. */
export async function propose(
  tx: Tx, orgId: string, ticketId: string, name: string, input: unknown, reason: string, candidates: ExternalIssue[] = [],
  actor: Actor = { type: "system", id: "agent" },
): Promise<string> {
  const action = findAction(name);
  if (!action || !(await getPack(tx, orgId)).actions.includes(name)) throw new PolicyError("This action is not available.");
  await lockTicket(tx, orgId, ticketId);
  const params = action.params.parse(input), paramsHash = hashOf(params);
  const policy = await action.policy({ tx, orgId, ticketId }, params);
  if (!policy.allowed) throw new PolicyError(policy.reason);
  const [{ id }] = await tx.insert(actionProposals).values({ orgId, ticketId, action: name, params, paramsHash, reason, candidates })
    .returning({ id: actionProposals.id });
  await audit(tx, orgId, ticketId, actor, "action.proposed", { proposalId: id, action: name, paramsHash });
  return id;
}

/** `paramsHash` is what the person saw. Approval of anything else is refused. */
export async function decide(
  tx: Tx, orgId: string, proposalId: string, member: Decider, decision: "approve" | "reject", paramsHash: string,
): Promise<void> {
  const p = await lockProposal(tx, orgId, proposalId);
  // A change that did not work can still be dismissed.
  const open = p.status === "proposed" || (decision === "reject" && (p.status === "failed" || p.status === "unknown"));
  if (!open || p.paramsHash !== paramsHash || hashOf(p.params) !== paramsHash) throw new ConflictError();
  const status = decision === "approve" ? "approved" : "rejected";
  await tx.update(actionProposals).set({ status, decidedBy: member.userId }).where(byId(orgId, proposalId));
  if (status === "approved") await enqueue(tx, "run-action", { orgId, proposalId });
  await audit(tx, orgId, p.ticketId, { type: "user", id: member.userId }, `action.${status}`, { proposalId, paramsHash });
}

/** Rejects a proposal and links the ticket to another issue from its list. */
export async function linkInstead(tx: Tx, orgId: string, proposalId: string, member: Decider, externalId: string): Promise<void> {
  const p = await lockProposal(tx, orgId, proposalId);
  const issue = p.candidates.find((c) => c.externalId === externalId);
  if (!issue) throw new NotFoundError("Issue");
  await decide(tx, orgId, proposalId, member, "reject", p.paramsHash);
  const params = { externalId, key: issue.key, title: issue.title };
  const id = await propose(tx, orgId, p.ticketId, "link_issue", params, "Chosen by a teammate", [], { type: "user", id: member.userId });
  await decide(tx, orgId, id, member, "approve", hashOf(params));
}

/** Runs an approved change again. After an unclear attempt, the worker first looks for its result. */
export async function retryProposal(tx: Tx, orgId: string, proposalId: string, member: Decider): Promise<void> {
  const p = await lockProposal(tx, orgId, proposalId);
  if (p.status !== "failed" && p.status !== "unknown") throw new ConflictError();
  await tx.update(actionProposals).set({ status: p.status === "failed" ? "approved" : "running", result: null }).where(byId(orgId, proposalId));
  await enqueue(tx, "run-action", { orgId, proposalId });
  await audit(tx, orgId, p.ticketId, { type: "user", id: member.userId }, "action.retried", { proposalId });
}

export async function lockProposal(tx: Tx, orgId: string, proposalId: string): Promise<Proposal> {
  const [p] = await tx.select().from(actionProposals).where(byId(orgId, proposalId)).for("update");
  if (!p) throw new NotFoundError("Proposal");
  return p;
}

export async function setProposalStatus(tx: Tx, p: Proposal, status: ProposalStatus, result: unknown = null): Promise<void> {
  await tx.update(actionProposals).set({ status, result, ...(status === "running" && !p.startedAt && { startedAt: new Date() }) }).where(byId(p.orgId, p.id));
  if (status !== "running") await audit(tx, p.orgId, p.ticketId, { type: "system", id: null }, `action.${status}`, { proposalId: p.id });
}

/** Everything a teammate may still need to act on. */
export async function openProposals(tx: Tx, orgId: string, ticketId: string) {
  const rows = await tx.select().from(actionProposals).where(and(eq(actionProposals.orgId, orgId), eq(actionProposals.ticketId, ticketId),
    notInArray(actionProposals.status, ["rejected", "done"]))).orderBy(asc(actionProposals.createdAt));
  return rows.map((p) => ({
    id: p.id, status: p.status, reason: p.reason, paramsHash: p.paramsHash, problem: (p.result as { problem?: string } | null)?.problem ?? null,
    approve: undefined as string | undefined, ...(findAction(p.action)?.describe(p.params) ?? { title: p.action }),
    candidates: p.candidates.filter((c) => c.externalId !== (p.params as { externalId?: string }).externalId),
  }));
}
