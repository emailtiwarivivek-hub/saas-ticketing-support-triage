"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireMember, requireRole } from "../../../../auth/session";
import { chooseTeam, disconnect } from "../../../../connectors/connections";
import { authorizeUrl, linearIsConfigured } from "../../../../connectors/linear/oauth";
import { addLookup } from "../../../../db/org-lookup";
import { withTenant } from "../../../../db/tenant";

const TEN_MINUTES = 600_000;

async function requireAdmin() {
  const me = await requireMember();
  requireRole(me, ["owner", "admin"]);
  return me;
}

export async function connectLinearAction() {
  const me = await requireAdmin();
  if (!linearIsConfigured()) throw new Error("Linear is not set up on this server");
  const state = randomBytes(32).toString("hex");
  await withTenant(me.orgId, (tx) => addLookup(tx, me.orgId, "oauth_state", state, me.userId, new Date(Date.now() + TEN_MINUTES)));
  redirect(authorizeUrl(state));
}

export async function chooseTeamAction(form: FormData) {
  const me = await requireAdmin();
  const { connectionId, teamId } = z.object({ connectionId: z.uuid(), teamId: z.string().min(1) }).parse(Object.fromEntries(form));
  await chooseTeam(me.orgId, me.userId, connectionId, teamId);
  revalidatePath("/settings/connections");
}

export async function disconnectAction(form: FormData) {
  const me = await requireAdmin();
  await disconnect(me.orgId, me.userId, z.uuid().parse(form.get("connectionId")));
  revalidatePath("/settings/connections");
}
