"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { hasTwoFactor, requireMember, requireRole } from "../../../../auth/session";
import { agentVersion } from "../../../../agent/version";
import { allowAuto, getModes, setMode } from "../../../../core/autonomy";
import { MAX_LIMIT_USD, setLimit } from "../../../../core/budget";
import { getPack, setPack } from "../../../../core/pack";
import { withTenant } from "../../../../db/tenant";
import { PACKS } from "../../../../packs/registry";

const schema = z.object({ ticketType: z.string(), mode: z.enum(["shadow", "approve", "auto"]) });

export async function setModeAction(form: FormData): Promise<void> {
  const me = await requireMember();
  requireRole(me, ["owner", "admin"]);
  const { ticketType, mode } = schema.parse(Object.fromEntries(form));
  // A stolen password alone must not be able to write to customers.
  if (mode === "auto" && !await hasTwoFactor()) throw new Error("Turn on two-step sign-in first");
  await withTenant(me.orgId, async (tx) => {
    const pack = await getPack(tx, me.orgId), type = pack.ticketTypes.find((t) => t.key === ticketType);
    if (!type) throw new Error("There is no such type");
    if (mode === "auto" && !type.canAutoSend) throw new Error("This type always needs a person");
    await (mode === "auto" ? allowAuto(tx, me.orgId, me.userId, ticketType, agentVersion(pack)) : setMode(tx, me.orgId, me.userId, ticketType, mode));
  });
  revalidatePath("/settings/autonomy");
}

/** Anyone in the team may stop automatic replies. Only an admin can start them. */
export async function stopAllAction(): Promise<void> {
  const me = await requireMember();
  await withTenant(me.orgId, async (tx) => {
    // Also types of a pack used earlier: tickets keep those.
    for (const [key, mode] of await getModes(tx, me.orgId))
      if (mode === "auto") await setMode(tx, me.orgId, me.userId, key, "approve");
  });
  revalidatePath("/settings/autonomy");
}

export async function setPackAction(form: FormData): Promise<void> {
  const me = await requireMember();
  requireRole(me, ["owner", "admin"]);
  const pack = z.enum(PACKS.map((p) => p.id)).parse(form.get("pack"));
  await withTenant(me.orgId, (tx) => setPack(tx, me.orgId, me.userId, pack));
  revalidatePath("/settings/autonomy");
}

export async function setLimitAction(form: FormData): Promise<void> {
  const me = await requireMember();
  requireRole(me, ["owner", "admin"]);
  const limit = z.coerce.number().int().min(0).max(MAX_LIMIT_USD).parse(form.get("limit"));
  await withTenant(me.orgId, (tx) => setLimit(tx, me.orgId, me.userId, limit));
  revalidatePath("/settings/autonomy");
}
