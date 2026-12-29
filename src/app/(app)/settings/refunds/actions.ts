"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireMember, requireRole } from "../../../../auth/session";
import { units } from "../../../../core/money";
import { saveLimits, savePolicy } from "../../../../core/refund-policy";
import { withTenant } from "../../../../db/tenant";

const amount = z.string().trim().regex(/^\d{1,9}(\.\d{1,2})?$/, { error: "Enter an amount like 50 or 49.90.", abort: true });
const whole = (max: number) => z.coerce.number("Enter a whole number.").int("Enter a whole number.").min(0, "Enter 0 or more.").max(max, `Enter at most ${max}.`);
const limits = z.object({
  currency: z.string().trim().toUpperCase().refine((c) => Intl.supportedValuesOf("currency").includes(c), "Enter a currency code like EUR."),
  perRefund: amount, perDay: amount, maxOrderAgeDays: whole(3650),
}).refine((l) => units(l.perRefund) <= units(l.perDay), "The limit per refund cannot be higher than the limit for 24 hours.");
const policy = z.object({
  windowDays: whole(3650), conditions: z.string().trim().max(1000).transform((s) => s.replaceAll("\0", "")), returnShippingPaidBy: z.enum(["store", "customer"]),
  excludedTags: z.string().max(2000).transform((s) => [...new Set(s.split(",").map((t) => t.trim()).filter(Boolean))]),
});
export type SaveState = { error?: string; saved?: boolean };

async function save<T>(schema: z.ZodType<T>, form: FormData, write: (orgId: string, userId: string, value: T) => Promise<void>): Promise<SaveState> {
  const me = await requireMember();
  requireRole(me, ["owner", "admin"]);
  const parsed = schema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  await write(me.orgId, me.userId, parsed.data);
  revalidatePath("/settings/refunds");
  return { saved: true };
}

export async function saveLimitsAction(_before: unknown, form: FormData): Promise<SaveState> {
  return save(limits, form, (orgId, userId, l) => withTenant(orgId, (tx) => saveLimits(tx, orgId, userId, l)));
}
export async function savePolicyAction(_before: unknown, form: FormData): Promise<SaveState> {
  return save(policy, form, (orgId, userId, p) => withTenant(orgId, (tx) => savePolicy(tx, orgId, userId, p)));
}
