"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireMember, requireRole } from "../../../../auth/session";
import { CompanyError, readDomain, saveCompany } from "../../../../core/companies";
import { withTenant } from "../../../../db/tenant";

const schema = z.object({
  id: z.uuid().optional(), name: z.string().trim().min(1, "Enter a name.").max(100),
  domain: z.string().max(400).transform(readDomain).pipe(z.string("Enter an email domain like acme.com.")), vip: z.literal("on").optional(),
});

export async function saveCompanyAction(_before: unknown, form: FormData): Promise<{ error?: string; saved?: boolean }> {
  const me = await requireMember();
  requireRole(me, ["owner", "admin"]);
  const parsed = schema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const { vip, ...rest } = parsed.data;
  try {
    await withTenant(me.orgId, (tx) => saveCompany(tx, me.orgId, me.userId, { ...rest, tier: vip ? "vip" : "standard" }));
  } catch (e) {
    if (e instanceof CompanyError) return { error: e.message };
    throw e;
  }
  revalidatePath("/settings/companies");
  return { saved: true };
}
