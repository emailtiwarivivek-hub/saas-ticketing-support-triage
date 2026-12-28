"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireMember } from "../../../auth/session";
import { ConflictError } from "../../../core/errors";
import { sendFixUpdates } from "../../../core/fix-updates";
import { withTenant } from "../../../db/tenant";

const schema = z.object({
  issueId: z.uuid(), releaseNote: z.string().trim().min(1, "Write what changed.").max(5000, "This is too long."),
  ticketIds: z.array(z.uuid()).min(1, "Choose at least one customer.").max(500),
});

export async function announceFixAction(input: { issueId: string; releaseNote: string; ticketIds: string[] }): Promise<{ error?: string }> {
  const me = await requireMember();
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  try {
    await withTenant(me.orgId, (tx) => sendFixUpdates(tx, me.orgId, { ...parsed.data, userId: me.userId, now: new Date() }));
  } catch (e) {
    if (!(e instanceof ConflictError)) throw e;
    revalidatePath("/fixes");
    return { error: "Something changed, so nothing was sent. The issue may be open again, or these customers were already told." };
  }
  revalidatePath("/fixes");
  return {};
}
