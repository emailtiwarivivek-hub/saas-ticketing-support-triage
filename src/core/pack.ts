import { eq } from "drizzle-orm";
import { packSettings } from "../db/schema";
import type { Tx } from "../db/tenant";
import { findPack } from "../packs/registry";
import type { Pack } from "../packs/types";
import { audit } from "./audit";

/** What kind of support team this organisation is. */
export async function getPack(tx: Tx, orgId: string): Promise<Pack> {
  const [row] = await tx.select().from(packSettings).where(eq(packSettings.orgId, orgId));
  return findPack(row?.pack);
}

export async function setPack(tx: Tx, orgId: string, userId: string, pack: Pack["id"]): Promise<void> {
  const from = (await getPack(tx, orgId)).id;
  if (from === pack) return;
  await tx.insert(packSettings).values({ orgId, pack }).onConflictDoUpdate({ target: packSettings.orgId, set: { pack } });
  await audit(tx, orgId, null, { type: "user", id: userId }, "pack.changed", { from, to: pack });
}
