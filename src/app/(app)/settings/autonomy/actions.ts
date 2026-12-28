"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { hasTwoFactor, requireMember, requireRole } from "../../../../auth/session";
import { AGENT_VERSION } from "../../../../agent/version";
import { allowAuto, getMode, setMode } from "../../../../core/autonomy";
import { MAX_LIMIT_USD, setLimit } from "../../../../core/budget";
import { withTenant } from "../../../../db/tenant";
import { defaultPack } from "../../../../packs/registry";

const schema = z.object({ ticketType: z.enum(defaultPack.ticketTypes.map((t) => t.key)), mode: z.enum(["shadow", "approve", "auto"]) });

export async function setModeAction(form: FormData): Promise<void> {
  const me = await requireMember();
  requireRole(me, ["owner", "admin"]);
  const { ticketType, mode } = schema.parse(Object.fromEntries(form));
  if (mode === "auto" && !defaultPack.ticketTypes.find((t) => t.key === ticketType)!.canAutoSend) throw new Error("This type always needs a person");
  // A stolen password alone must not be able to write to customers.
  if (mode === "auto" && !await hasTwoFactor()) throw new Error("Turn on two-step sign-in first");
  await withTenant(me.orgId, (tx) => mode === "auto" ? allowAuto(tx, me.orgId, me.userId, ticketType, AGENT_VERSION)
    : setMode(tx, me.orgId, me.userId, ticketType, mode));
  revalidatePath("/settings/autonomy");
}

/** Anyone in the team may stop automatic replies. Only an admin can start them. */
export async function stopAllAction(): Promise<void> {
  const me = await requireMember();
  await withTenant(me.orgId, async (tx) => {
    for (const { key } of defaultPack.ticketTypes)
      if (await getMode(tx, me.orgId, key) === "auto") await setMode(tx, me.orgId, me.userId, key, "approve");
  });
  revalidatePath("/settings/autonomy");
}

export async function setLimitAction(form: FormData): Promise<void> {
  const me = await requireMember();
  requireRole(me, ["owner", "admin"]);
  const limit = z.coerce.number().int().min(0).max(MAX_LIMIT_USD).parse(form.get("limit"));
  await withTenant(me.orgId, (tx) => setLimit(tx, me.orgId, me.userId, limit));
  revalidatePath("/settings/autonomy");
}
