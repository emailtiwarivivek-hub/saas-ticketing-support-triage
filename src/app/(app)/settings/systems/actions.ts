"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireMember, requireRole } from "../../../../auth/session";
import { DirectoryError, saveSystem } from "../../../../core/directory";
import { withTenant } from "../../../../db/tenant";

const schema = z.object({
  id: z.uuid().optional(), name: z.string().trim().min(1, "Enter a name.").max(100),
  levels: z.string().max(1000).transform((s) => [...new Set(s.split(",").map((l) => l.trim()).filter(Boolean))]).pipe(z.array(z.string().max(100)).min(1, "Enter at least one access level.").max(20, "Enter at most 20 access levels.")),
  owner: z.string().trim().max(320), sensitive: z.literal("on").optional(),
});

export async function saveSystemAction(_before: unknown, form: FormData): Promise<{ error?: string; saved?: boolean }> {
  const me = await requireMember();
  requireRole(me, ["owner", "admin"]);
  const parsed = schema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const { sensitive, levels, ...rest } = parsed.data;
  try {
    await withTenant(me.orgId, (tx) => saveSystem(tx, me.orgId, me.userId, { ...rest, accessLevels: levels, sensitivity: sensitive ? "sensitive" : "standard" }));
  } catch (e) {
    if (e instanceof DirectoryError) return { error: e.message };
    throw e;
  }
  revalidatePath("/settings/systems");
  return { saved: true };
}
