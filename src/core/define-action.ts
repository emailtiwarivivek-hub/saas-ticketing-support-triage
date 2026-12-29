import type { z } from "zod";
import { ServiceRejectedError } from "../connectors/errors";
import type { Tx } from "../db/tenant";

export type ActionContext = { orgId: string; ticketId: string; proposalId?: string };
export type PolicyContext = ActionContext & { tx: Tx };
export type Policy = { allowed: true } | { allowed: false; reason: string };

/** A change outside this app. It runs only after a person approved these exact parameters. */
export interface Action<P = unknown, R = unknown> {
  name: string;
  params: z.ZodType<P>;
  /** What the teammate approves. Made from the parameters, never from the model's own words about them. */
  describe(p: P): { title: string; details?: string; approve?: string };
  policy(ctx: PolicyContext, p: P): Promise<Policy>;
  execute(ctx: ActionContext, p: P, key: string): Promise<R>;
  /** Whether an earlier, interrupted attempt with this key already worked. Throws when that cannot be told. */
  findExisting(ctx: ActionContext, p: P, key: string): Promise<R | null>;
  /** Saves the result, together with the proposal's new status. */
  complete(tx: Tx, ctx: ActionContext, result: R): Promise<void>;
}
/** What was approved does not fit any more, and nothing was done. `params` is a new suggestion that a person must approve again, if there is one. */
export class ChangedError extends ServiceRejectedError {
  override name = "ChangedError";
  constructor(detail: string, readonly params: unknown) { super("changed", detail); }
}
export const defineAction = <P, R>(action: Action<P, R>) => action as unknown as Action;
