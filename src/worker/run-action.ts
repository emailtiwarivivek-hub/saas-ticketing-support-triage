import { ConnectionLostError, ServiceRejectedError } from "../connectors/errors";
import { lockProposal, PolicyError, propose, setProposalStatus } from "../core/actions";
import { ChangedError } from "../core/define-action";
import { NotFoundError } from "../core/errors";
import { getPack } from "../core/pack";
import { withTenant } from "../db/tenant";
import { findAction } from "../packs/actions";
import type { Jobs } from "./queue";

/** Runs one approved change. After an interruption it first looks for the earlier attempt's result. */
export async function runAction({ orgId, proposalId }: Jobs["run-action"], lastAttempt: boolean): Promise<void> {
  const work = await withTenant(orgId, async (tx) => {
    const p = await lockProposal(tx, orgId, proposalId).catch((e) => { if (e instanceof NotFoundError) return null; throw e; });
    if (!p || (p.status !== "approved" && p.status !== "running")) return null;
    const action = findAction(p.action), ctx = { orgId, ticketId: p.ticketId, proposalId };
    // An interrupted attempt is still finished, even if the pack was changed meanwhile.
    if (!action || (p.status === "approved" && !(await getPack(tx, orgId)).actions.includes(p.action))) { await setProposalStatus(tx, p, "failed", { problem: "This action is no longer available." }); return null; }
    const params = action.params.parse(p.params), interrupted = p.status === "running";
    // An interrupted attempt may have worked already, so the rules cannot undo it now.
    const policy = interrupted ? { allowed: true as const } : await action.policy({ tx, ...ctx }, params);
    if (!policy.allowed) { await setProposalStatus(tx, p, "failed", { problem: policy.reason }); return null; }
    await setProposalStatus(tx, p, "running");
    return { p, action, params, ctx, interrupted };
  });
  if (!work) return;
  const { p, action, params, ctx } = work;
  const finish = (status: "done" | "failed" | "unknown", result: unknown) => withTenant(orgId, async (tx) => {
    const now = await lockProposal(tx, orgId, p.id);
    if (now.status !== "running") return;
    if (status === "done") await action.complete(tx, ctx, result);
    await setProposalStatus(tx, p, status, result);
  });

  let checking = work.interrupted, result: unknown;
  try {
    const existing = checking ? await action.findExisting(ctx, params, p.idempotencyKey) : null;
    checking = false;
    result = existing ?? await action.execute(ctx, params, p.idempotencyKey);
  } catch (e) {
    // An earlier attempt may have caused the change, so only a person can tell.
    if (e instanceof ChangedError && work.interrupted) return finish("unknown", null);
    if (e instanceof ChangedError) return replace(p, e);
    if (!checking && e instanceof ConnectionLostError) return finish("failed", { problem: "The connected service needs to be connected again." });
    if (!checking && e instanceof ServiceRejectedError) return finish("failed", { problem: e.detail ?? "The connected service did not accept this." });
    // The request may have arrived even though no answer came back.
    if (lastAttempt || e instanceof ConnectionLostError) await finish("unknown", null);
    throw e;
  }
  await finish("done", result);
}

/** Withdraws a change that no longer fits, and suggests the new one for approval instead. */
async function replace(p: Awaited<ReturnType<typeof lockProposal>>, change: ChangedError): Promise<void> {
  await withTenant(p.orgId, async (tx) => {
    const now = await lockProposal(tx, p.orgId, p.id);
    if (now.status !== "running") return;
    await setProposalStatus(tx, now, change.params ? "rejected" : "failed", { problem: change.detail });
    if (change.params) await propose(tx, p.orgId, p.ticketId, p.action, change.params, p.reason);
  }).catch(async (e) => {
    if (!(e instanceof PolicyError)) throw e;
    await withTenant(p.orgId, async (tx) => { const now = await lockProposal(tx, p.orgId, p.id); if (now.status === "running") await setProposalStatus(tx, now, "failed", { problem: `${change.detail} ${e.message}` }); });
  });
}
