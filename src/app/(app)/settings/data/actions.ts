"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireMember, requireRole } from "../../../../auth/session";
import { eraseContact, eraseOrg, findContact, type EraseReport } from "../../../../core/erase";
import { ConflictError, NotFoundError } from "../../../../core/errors";
import { RETENTION_MONTHS, setRetention } from "../../../../core/retention";
import { withTenant } from "../../../../db/tenant";

async function requireAdmin() {
  const me = await requireMember();
  requireRole(me, ["owner", "admin"]);
  return me;
}

export type EraseState = { error?: string; found?: { id: string; name: string; email: string; tickets: number }; report?: EraseReport };

export async function findCustomerAction(email: string): Promise<EraseState> {
  const me = await requireAdmin();
  const found = await withTenant(me.orgId, (tx) => findContact(tx, me.orgId, String(email)));
  return found ? { found } : { error: "No customer has this address." };
}

export async function eraseCustomerAction(contactId: string): Promise<EraseState> {
  const me = await requireAdmin();
  try {
    return { report: await eraseContact(me.orgId, z.uuid().parse(contactId), { type: "user", id: me.userId }) };
  } catch (e) {
    if (e instanceof NotFoundError) return { error: e.message };
    throw e;
  }
}

export async function setRetentionAction(form: FormData): Promise<void> {
  const me = await requireAdmin();
  const months = z.coerce.number().refine((n) => RETENTION_MONTHS.some((m) => m === n)).parse(form.get("months"));
  await withTenant(me.orgId, (tx) => setRetention(tx, me.orgId, me.userId, months));
  revalidatePath("/settings/data");
}

export async function deleteOrgAction(_before: unknown, form: FormData): Promise<{ error?: string }> {
  const me = await requireMember();
  requireRole(me, ["owner"]);
  try {
    await eraseOrg(me.orgId, String(form.get("name")), me.userId);
  } catch (e) {
    if (e instanceof ConflictError) return { error: "The name does not match. Nothing was deleted." };
    throw e;
  }
  redirect("/sign-in");
}
