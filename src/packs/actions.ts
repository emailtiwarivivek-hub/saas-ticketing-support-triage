import type { Action } from "../core/define-action";
import { createIssue, linkIssue } from "./b2b-saas/actions";
import { defaultPack } from "./registry";

const ACTIONS: Action[] = [linkIssue, createIssue];

/** Null for anything the pack does not list. */
export const findAction = (name: string): Action | null =>
  defaultPack.actions.includes(name) ? ACTIONS.find((a) => a.name === name) ?? null : null;
