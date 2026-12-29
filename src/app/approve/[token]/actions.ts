"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { isSignedInAs } from "../../../auth/session";
import { checkCode, decideAccess, findApproval, requestCode } from "../../../core/access";
import { ConflictError } from "../../../core/errors";
import { withTenant } from "../../../db/tenant";

export type Answer = { error?: string; sent?: boolean };
const CLOSED = { error: "This request is no longer open. Load the page again." };

export async function sendCodeAction(token: string): Promise<Answer> {
  const view = await findApproval(String(token));
  if (!view?.open) return CLOSED;
  if (view.mustSignIn && !await isSignedInAs(view.approverEmail)) return { error: "Sign in first." };
  const result = await withTenant(view.orgId, (tx) => requestCode(tx, view.orgId, view.approvalId, new Date()));
  if (result === "none_left") return { error: "Too many codes were sent for this request. Ask IT to help." };
  return result === "wait" ? { sent: true, error: "A code was sent less than a minute ago. Check your email first." } : { sent: true };
}

const schema = z.object({ code: z.string().max(20), paramsHash: z.string(), decision: z.enum(["approved", "denied"]), comment: z.string().max(1000).default("") });

export async function decideAction(token: string, input: z.input<typeof schema>): Promise<Answer> {
  const parsed = schema.safeParse(input), view = await findApproval(String(token));
  if (!parsed.success) return { error: "Enter the code, and at most 1000 characters of comment." };
  if (!view?.open) return CLOSED;
  if (view.mustSignIn && !await isSignedInAs(view.approverEmail)) return { error: "Sign in first." };
  const { code, paramsHash, decision, comment } = parsed.data, { orgId, approvalId } = view, now = new Date();
  // Counted on its own, so that a failed decision cannot give attempts back.
  if (!await withTenant(orgId, (tx) => checkCode(tx, orgId, approvalId, code, now))) return { error: "This code is wrong or too old. After 5 attempts, ask for a new one." };
  try {
    await withTenant(orgId, (tx) => decideAccess(tx, orgId, approvalId, decision, paramsHash, now, comment.replaceAll("\0", "")));
  } catch (e) {
    if (e instanceof ConflictError) return CLOSED;
    throw e;
  }
  revalidatePath("/approve/[token]", "page");
  return {};
}
