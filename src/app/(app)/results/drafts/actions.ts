"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireMember, requireRole } from "../../../../auth/session";
import { reviewDraft } from "../../../../core/autonomy";
import { withTenant } from "../../../../db/tenant";

const schema = z.object({
  draftId: z.uuid(), outcome: z.enum(["unchanged", "minor", "major", "rejected"]), critical: z.literal("on").optional().transform(Boolean) });

export async function reviewDraftAction(form: FormData): Promise<void> {
  const me = await requireMember();
  requireRole(me, ["owner", "admin"]);
  const { draftId, ...review } = schema.parse(Object.fromEntries(form));
  await withTenant(me.orgId, (tx) => reviewDraft(tx, me.orgId, me.userId, draftId, review));
  revalidatePath("/results/drafts");
}
