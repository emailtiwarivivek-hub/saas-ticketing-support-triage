import { and, eq, ne } from "drizzle-orm";
import { audit } from "../core/audit";
import { NotFoundError } from "../core/errors";
import { connections, type ConnectionSettings } from "../db/schema";
import { addLookup, takeLookup } from "../db/org-lookup";
import { withTenant, type Tx } from "../db/tenant";
import { enqueue } from "../worker/queue";
import { decrypt, encrypt } from "./crypto";
import { ConnectedElsewhereError, ConnectionLostError } from "./errors";
import { credentialsSchema, refresh, revoke, type Credentials } from "./linear/oauth";

type Provider = "linear";
/** What screens may see. Never includes credentials. */
export type ConnectionView = { id: string; status: "active" | "needs_attention"; settings: ConnectionSettings };

const byId = (orgId: string, id: string) => and(eq(connections.orgId, orgId), eq(connections.id, id));

export async function getConnection(orgId: string, provider: Provider): Promise<ConnectionView | null> {
  const [row] = await withTenant(orgId, (tx) => tx.select({ id: connections.id, status: connections.status, settings: connections.settings })
    .from(connections).where(and(eq(connections.orgId, orgId), eq(connections.provider, provider), ne(connections.status, "disconnected"))));
  return row ? row as ConnectionView : null;
}

export async function activeConnection(orgId: string, provider: Provider): Promise<ConnectionView | null> {
  const connection = await getConnection(orgId, provider);
  return connection?.status === "active" ? connection : null;
}

/** Adds the connection, or renews it. An organisation has one workspace per service, and a workspace one organisation. */
export async function saveConnection(orgId: string, userId: string, input: {
  provider: Provider; externalOrgId: string; credentials: Credentials; settings: ConnectionSettings;
}): Promise<void> {
  const { provider, externalOrgId, settings } = input;
  const { value: credentialsEncrypted, keyVersion } = encrypt(orgId, JSON.stringify(input.credentials));
  await withTenant(orgId, async (tx) => {
    for (const old of await tx.select().from(connections).where(and(eq(connections.orgId, orgId), eq(connections.provider, provider),
      ne(connections.externalOrgId, externalOrgId), ne(connections.status, "disconnected"))).for("update"))
      await forget(tx, old);
    const [before] = await tx.select({ settings: connections.settings }).from(connections)
      .where(and(eq(connections.orgId, orgId), eq(connections.provider, provider), eq(connections.externalOrgId, externalOrgId)));
    const chosen = settings.teams.find((t) => t.id === before?.settings.teamId)?.id;
    const values = { credentialsEncrypted, keyVersion, status: "active" as const, settings: { ...settings, teamId: chosen ?? settings.teamId } };
    const [{ id }] = await tx.insert(connections).values({ orgId, provider, externalOrgId, ...values })
      .onConflictDoUpdate({ target: [connections.orgId, connections.provider, connections.externalOrgId], set: values })
      .returning({ id: connections.id });
    await takeLookup(tx, provider, externalOrgId);
    await addLookup(tx, orgId, provider, externalOrgId, id);
    await audit(tx, orgId, null, { type: "user", id: userId }, "connection.added", { provider, connectionId: id });
  }).catch((e) => {
    if (e?.cause?.code === "23505" && e.cause.table === "org_lookup") throw new ConnectedElsewhereError();
    throw e;
  });
}

export async function chooseTeam(orgId: string, userId: string, connectionId: string, teamId: string): Promise<void> {
  await withTenant(orgId, async (tx) => {
    const [row] = await tx.select().from(connections).where(byId(orgId, connectionId)).for("update");
    if (!row?.settings.teams.some((t) => t.id === teamId)) throw new NotFoundError("Team");
    await tx.update(connections).set({ settings: { ...row.settings, teamId } }).where(byId(orgId, connectionId));
    await audit(tx, orgId, null, { type: "user", id: userId }, "connection.team_chosen", { connectionId, teamId });
  });
}

export async function disconnect(orgId: string, userId: string, connectionId: string): Promise<void> {
  const row = await withTenant(orgId, async (tx) => {
    const [row] = await tx.select().from(connections).where(byId(orgId, connectionId)).for("update");
    if (!row || row.status === "disconnected") return null;
    await forget(tx, row);
    await audit(tx, orgId, null, { type: "user", id: userId }, "connection.removed", { connectionId });
    return row;
  });
  if (row) await revoke(read(row).accessToken);
}

async function forget(tx: Tx, row: typeof connections.$inferSelect): Promise<void> {
  await takeLookup(tx, row.provider, row.externalOrgId);
  await tx.update(connections).set({ status: "disconnected", credentialsEncrypted: "" }).where(byId(row.orgId, row.id));
}

const read = (row: typeof connections.$inferSelect): Credentials =>
  credentialsSchema.parse(JSON.parse(decrypt(row.orgId, row.credentialsEncrypted, row.keyVersion)));

/**
 * A working access token. `rejected` is one the service has just refused, so a different one is needed.
 * The row stays locked during a refresh, because each refresh token works only once.
 */
export async function accessToken(orgId: string, connectionId: string, rejected?: string): Promise<string> {
  const token = await withTenant(orgId, async (tx) => {
    const [row] = await tx.select().from(connections).where(byId(orgId, connectionId)).for("update");
    if (row?.status !== "active") return null;
    const current = read(row);
    if (current.accessToken !== rejected && current.needsRefreshAt > Date.now()) return current.accessToken;
    const renewed = await refresh(current.refreshToken);
    if (!renewed) { await needsAttention(tx, orgId, connectionId); return null; }
    const { value: credentialsEncrypted, keyVersion } = encrypt(orgId, JSON.stringify(renewed));
    await tx.update(connections).set({ credentialsEncrypted, keyVersion }).where(byId(orgId, connectionId));
    return renewed.accessToken;
  });
  if (!token) throw new ConnectionLostError();
  return token;
}

/** Pauses the connection. Admins hear about it once, however many requests fail. */
export async function needsAttention(tx: Tx, orgId: string, connectionId: string): Promise<void> {
  const [changed] = await tx.update(connections).set({ status: "needs_attention" })
    .where(and(byId(orgId, connectionId), eq(connections.status, "active"))).returning({ id: connections.id });
  if (!changed) return;
  await enqueue(tx, "connection-alert", { orgId, connectionId });
  await audit(tx, orgId, null, { type: "system", id: null }, "connection.lost", { connectionId });
}
