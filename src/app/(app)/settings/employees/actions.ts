"use server";

import { revalidatePath } from "next/cache";
import { requireMember, requireRole } from "../../../../auth/session";
import { importEmployees, previewImport, type ImportResult } from "../../../../core/directory";
import { withTenant } from "../../../../db/tenant";

const clean = (csv: unknown) => String(csv).replaceAll("\0", "").toWellFormed();

export async function previewAction(csv: string): Promise<ImportResult> {
  const me = await requireMember();
  requireRole(me, ["owner", "admin"]);
  const { added, updated, deactivated, errors, needsConfirmation } = await withTenant(me.orgId, (tx) => previewImport(tx, me.orgId, clean(csv)));
  return { added, updated, deactivated, errors, needsConfirmation };
}

export async function importAction(csv: string, confirmed: boolean): Promise<ImportResult & { saved: boolean }> {
  const me = await requireMember();
  requireRole(me, ["owner", "admin"]);
  const result = await withTenant(me.orgId, (tx) => importEmployees(tx, me.orgId, me.userId, clean(csv), confirmed === true));
  revalidatePath("/settings/employees");
  return result;
}
