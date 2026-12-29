import type { Action } from "../core/define-action";
import { createIssue, linkIssue } from "./b2b-saas/actions";
import { proposeRefund, proposeReturn } from "./ecommerce/actions";

const ACTIONS: Action[] = [linkIssue, createIssue, proposeRefund, proposeReturn];

/** Whether an organisation may use it is decided by its pack, in core/actions.ts and worker/run-action.ts. */
export const findAction = (name: string): Action | null => ACTIONS.find((a) => a.name === name) ?? null;
