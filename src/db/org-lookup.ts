import { createHash } from "node:crypto";
import { and, asc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { systemDb } from "./client";
import { orgLookup, type Provider } from "./schema";
import type { Tx } from "./tenant";

export type LookupKind = Provider | "oauth_state" | "resolution_link" | "requester_link" | "approval_link" | "order_link" | "retired_slug";

const hash = (key: string) => createHash("sha256").update(key).digest("hex");

/** The only way to learn which organisation an outside key belongs to. */
export async function findOrg(kind: LookupKind, key: string): Promise<{ orgId: string; targetId: string } | null> {
  const [row] = await systemDb.select({ orgId: orgLookup.orgId, targetId: orgLookup.targetId }).from(orgLookup)
    .where(and(eq(orgLookup.kind, kind), eq(orgLookup.keyHash, hash(key)), or(isNull(orgLookup.expiresAt), gt(orgLookup.expiresAt, new Date()))));
  return row ?? null;
}

/** For daily checks: every organisation that has a key of this kind. */
export async function orgsWith(kind: LookupKind): Promise<string[]> {
  const rows = await systemDb.selectDistinct({ orgId: orgLookup.orgId }).from(orgLookup).where(eq(orgLookup.kind, kind)).orderBy(asc(orgLookup.orgId));
  return rows.map((r) => r.orgId);
}

/** Throws a unique violation when another organisation holds this key. */
export async function addLookup(tx: Tx, orgId: string, kind: LookupKind, key: string, targetId: string, expiresAt?: Date): Promise<void> {
  // Written out, because the app role may not read this table and Drizzle's insert would ask for no less.
  await tx.execute(sql`insert into control.org_lookup (kind, key_hash, org_id, target_id, expires_at)
    values (${kind}, ${hash(key)}, ${orgId}, ${targetId}, ${expiresAt?.toISOString() ?? null})`);
}

/** Removes this organisation's key. Returns its target, or null if it was missing, used or expired. */
export async function takeLookup(tx: Tx, kind: LookupKind, key: string): Promise<string | null> {
  const { rows } = await tx.execute<{ target: string | null }>(sql`select control.take_lookup(${kind}, ${hash(key)}) as target`);
  return rows[0].target;
}
