import { eq } from "drizzle-orm";
import { z } from "zod";
import { ServiceRejectedError, ServiceUnavailableError } from "../../src/connectors/errors";
import { decide, openProposals, PolicyError, propose, retryProposal } from "../../src/core/actions";
import type { Action, Policy } from "../../src/core/define-action";
import { ConflictError } from "../../src/core/errors";
import { actionProposals, auditEvents } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { runAction } from "../../src/worker/run-action";
import { queuedJobs, resetDb } from "../helpers/db";
import { ticketFrom } from "../helpers/tickets";

const fake = vi.hoisted(() => ({
  policy: vi.fn(), execute: vi.fn(), findExisting: vi.fn(), complete: vi.fn(),
}));
vi.mock("../../src/packs/actions", () => ({
  findAction: (name: string) => name === "refund" ? { name, params: z.strictObject({ amount: z.number(), to: z.string() }),
    describe: (p: { amount: number; to: string }) => ({ title: `Refund ${p.amount} to ${p.to}` }), ...fake } as unknown as Action : null,
}));
vi.mock("../../src/core/pack", () => ({ getPack: async () => ({ actions: ["refund"] }) }));

let ticketId: string;
beforeEach(async () => {
  await resetDb();
  vi.resetAllMocks();
  fake.policy.mockResolvedValue({ allowed: true } satisfies Policy);
  fake.execute.mockResolvedValue({ ref: "r1" });
  fake.findExisting.mockResolvedValue(null);
  ticketId = (await ticketFrom("x")).ticketId;
});

const org = "org_a", me = { userId: "u1" };
const make = (params: unknown = { amount: 5, to: "Dana" }) => withTenant(org, (tx) => propose(tx, org, ticketId, "refund", params, "MODEL WORDS"));
const row = async (id: string) => (await withTenant(org, (tx) => tx.select().from(actionProposals).where(eq(actionProposals.id, id))))[0];
const approve = async (id: string, hash?: string) => {
  const paramsHash = hash ?? (await row(id)).paramsHash;
  return withTenant(org, (tx) => decide(tx, org, id, me, "approve", paramsHash));
};
const run = (proposalId: string, last = false) => runAction({ orgId: org, proposalId }, last);

test("approval covers the exact parameters", async () => {
  const id = await make(), other = await make({ to: "Dana", amount: 6 });
  await expect(approve(id, (await row(other)).paramsHash)).rejects.toThrow(ConflictError);
  // The same parameters in another order are the same parameters.
  expect((await row(await make({ to: "Dana", amount: 5 }))).paramsHash).toBe((await row(id)).paramsHash);
  await withTenant(org, (tx) => tx.update(actionProposals).set({ params: { amount: 500, to: "Dana" } }).where(eq(actionProposals.id, id)));
  await expect(approve(id)).rejects.toThrow(ConflictError);
  expect(await queuedJobs("run-action")).toEqual([]);
});

test("two simultaneous approvals run the action once", async () => {
  const id = await make();
  const results = await Promise.allSettled([approve(id), approve(id)]);
  expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  expect(await queuedJobs("run-action")).toHaveLength(1);
  await run(id);
  await run(id);
  expect(fake.execute).toHaveBeenCalledTimes(1);
  expect(await row(id)).toMatchObject({ status: "done", decidedBy: "u1", result: { ref: "r1" } });
  expect(fake.complete).toHaveBeenCalledTimes(1);
});

test("nothing runs without approval, and a rejected action never runs", async () => {
  const id = await make();
  await run(id);
  const { paramsHash } = await row(id);
  await withTenant(org, (tx) => decide(tx, org, id, me, "reject", paramsHash));
  await run(id);
  await expect(approve(id)).rejects.toThrow(ConflictError);
  expect(fake.execute).not.toHaveBeenCalled();
});

test("the rules are checked when proposed and again just before running", async () => {
  fake.policy.mockResolvedValueOnce({ allowed: false, reason: "Too much." });
  await expect(make()).rejects.toThrow(new PolicyError("Too much."));
  const id = await make();
  await approve(id);
  fake.policy.mockResolvedValueOnce({ allowed: false, reason: "Already refunded." });
  await run(id);
  expect(fake.execute).not.toHaveBeenCalled();
  expect(await row(id)).toMatchObject({ status: "failed", result: { problem: "Already refunded." } });
});

test("after an interruption, the earlier result is looked for before trying again", async () => {
  const id = await make();
  await approve(id);
  fake.execute.mockRejectedValueOnce(new ServiceUnavailableError("timeout"));
  await expect(run(id)).rejects.toThrow(ServiceUnavailableError);
  fake.findExisting.mockResolvedValueOnce({ ref: "earlier" });
  await run(id);
  expect(fake.execute).toHaveBeenCalledTimes(1);
  expect(await row(id)).toMatchObject({ status: "done", result: { ref: "earlier" } });
});

test("if that cannot tell, the status is unknown, and checking again can settle it", async () => {
  const id = await make();
  await approve(id);
  fake.execute.mockRejectedValueOnce(new ServiceUnavailableError("timeout"));
  await expect(run(id)).rejects.toThrow();
  fake.findExisting.mockRejectedValueOnce(new ServiceUnavailableError("timeout"));
  await expect(run(id, true)).rejects.toThrow();
  expect((await row(id)).status).toBe("unknown");
  await withTenant(org, (tx) => retryProposal(tx, org, id, me));
  fake.findExisting.mockResolvedValueOnce({ ref: "earlier" });
  await run(id);
  expect((await row(id)).status).toBe("done");
  expect(fake.execute).toHaveBeenCalledTimes(1);
});

test("a refused action fails without retrying, and can be tried again or dismissed", async () => {
  const id = await make();
  await approve(id);
  fake.execute.mockRejectedValueOnce(new ServiceRejectedError("INPUT_ERROR"));
  await run(id);
  expect((await row(id)).status).toBe("failed");
  await withTenant(org, (tx) => retryProposal(tx, org, id, me));
  await run(id);
  expect((await row(id)).status).toBe("done");
});

test("the card shows the real parameters, and unknown actions are refused", async () => {
  await make();
  expect(await withTenant(org, (tx) => openProposals(tx, org, ticketId))).toEqual([expect.objectContaining({ title: "Refund 5 to Dana", reason: "MODEL WORDS" })]);
  await expect(withTenant(org, (tx) => propose(tx, org, ticketId, "delete_everything", {}, "r"))).rejects.toThrow(PolicyError);
  await expect(make({ amount: 5, to: "Dana", extra: 1 })).rejects.toThrow();
});

test("proposal, decision and result are audited", async () => {
  const id = await make();
  await approve(id);
  await run(id);
  const events = await withTenant(org, (tx) => tx.select().from(auditEvents).where(eq(auditEvents.ticketId, ticketId)));
  expect(events.filter((e) => e.action.startsWith("action.")).map((e) => [e.action, e.actorId])).toEqual(
    [["action.proposed", "agent"], ["action.approved", "u1"], ["action.done", null]]);
});
