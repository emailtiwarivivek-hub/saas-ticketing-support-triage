"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireMember, requireRole } from "../../../../auth/session";
import { connectorFor } from "../../../../connectors/connect";
import { chooseTeam, disconnect, setAsking } from "../../../../connectors/connections";
import { serviceFor } from "../../../../connectors/services";
import { addLookup } from "../../../../db/org-lookup";
import { withTenant } from "../../../../db/tenant";

const TEN_MINUTES = 600_000;

async function requireAdmin() {
  const me = await requireMember();
  requireRole(me, ["owner", "admin"]);
  return me;
}

export async function connectAction(_: { error?: string }, form: FormData): Promise<{ error?: string }> {
  const me = await requireAdmin();
  const connector = connectorFor(String(form.get("provider")));
  if (!connector?.configured()) throw new Error("This service is not set up on this server");
  const account = connector.account ? connector.account.read(String(form.get("account") ?? "")) : "";
  if (account === null) return { error: `Enter your ${serviceFor(connector.provider).label} address, like ${connector.account!.example}.` };
  const state = randomBytes(32).toString("hex");
  await withTenant(me.orgId, (tx) => addLookup(tx, me.orgId, "oauth_state", state, [me.userId, connector.provider, account].join(" "), new Date(Date.now() + TEN_MINUTES)));
  redirect(connector.authorizeUrl(state, account));
}

export async function chooseTeamAction(form: FormData) {
  const me = await requireAdmin();
  const { connectionId, teamId } = z.object({ connectionId: z.uuid(), teamId: z.string().min(1) }).parse(Object.fromEntries(form));
  await chooseTeam(me.orgId, me.userId, connectionId, teamId);
  revalidatePath("/settings/connections");
}

export async function setAskingAction(form: FormData) {
  const me = await requireAdmin();
  await setAsking(me.orgId, me.userId, z.uuid().parse(form.get("connectionId")), form.get("ask") === "on");
  revalidatePath("/settings/connections");
}

export async function disconnectAction(form: FormData) {
  const me = await requireAdmin();
  await disconnect(me.orgId, me.userId, z.uuid().parse(form.get("connectionId")));
  revalidatePath("/settings/connections");
}
