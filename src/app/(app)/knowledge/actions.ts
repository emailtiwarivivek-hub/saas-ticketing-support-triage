"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireMember, requireRole } from "../../../auth/session";
import { knowledgeDocs } from "../../../db/schema";
import { withTenant } from "../../../db/tenant";
import { importDoc, readAudience } from "../../../knowledge/import";

const pageUrl = z.url({ protocol: /^https?$/, error: "Enter a full web address, starting with https://" }).max(2000);

export async function importUrlAction(url: string, audience?: string): Promise<{ error?: string }> {
  const me = await requireMember();
  requireRole(me, ["owner", "admin"]);
  const parsed = pageUrl.safeParse(url);
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  await withTenant(me.orgId, (tx) => importDoc(tx, me.orgId, { source: "url", url: parsed.data, audience: readAudience(audience) }));
  revalidatePath("/knowledge");
  return {};
}

export async function deleteDocAction(docId: string): Promise<{ error?: string }> {
  const me = await requireMember();
  requireRole(me, ["owner", "admin"]);
  const id = z.uuid().parse(docId);
  await withTenant(me.orgId, (tx) =>
    tx.delete(knowledgeDocs).where(and(eq(knowledgeDocs.orgId, me.orgId), eq(knowledgeDocs.id, id))));
  revalidatePath("/knowledge");
  return {};
}
