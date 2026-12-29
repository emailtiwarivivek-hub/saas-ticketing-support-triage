import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { knowledgeChunks, knowledgeDocs } from "../db/schema";
import type { Tx } from "../db/tenant";
import { enqueue } from "../worker/queue";
import { chunk } from "./chunk";
import { ImportError } from "./fetch-url";

export type Audience = "public" | "internal";
/** Undefined keeps what it was. */
export const readAudience = (v: unknown): Audience | undefined => v === "internal" || v === "public" ? v : undefined;
export type DocInput = { audience?: Audience } & ({ source: "url"; url: string } | { source: "markdown" | "pdf"; title: string; content: Buffer });

/** Records a document and queues the job that reads it. The same address or title again refreshes it. */
export async function importDoc(tx: Tx, orgId: string, input: DocInput): Promise<string> {
  const origin = input.source === "url" ? new URL(input.url).href : input.title;
  const { audience } = input;
  const upload = input.source === "url" ? null : input.content;
  const [{ id: docId }] = await tx.insert(knowledgeDocs)
    .values({ orgId, source: input.source, origin, title: origin, upload, audience })
    .onConflictDoUpdate({
      target: [knowledgeDocs.orgId, knowledgeDocs.source, knowledgeDocs.origin],
      set: { status: "pending", error: null, upload, audience },
    }).returning({ id: knowledgeDocs.id });
  await enqueue(tx, "import-doc", { orgId, docId });
  return docId;
}

/** Replaces a document's chunks, unless its text is the same as last time. */
export async function saveText(tx: Tx, orgId: string, docId: string, title: string, raw: string): Promise<void> {
  const text = raw.replaceAll("\0", "").toWellFormed();
  const thisDoc = and(eq(knowledgeDocs.orgId, orgId), eq(knowledgeDocs.id, docId));
  const [doc] = await tx.select({ hash: knowledgeDocs.contentHash }).from(knowledgeDocs).where(thisDoc).for("update");
  if (!doc) return; // deleted meanwhile
  const contentHash = createHash("sha256").update(`${title}\n${text}`).digest("hex");
  if (doc.hash !== contentHash) {
    const chunks = chunk(text);
    if (!chunks.length) throw new ImportError("No readable text found");
    await tx.delete(knowledgeChunks).where(and(eq(knowledgeChunks.orgId, orgId), eq(knowledgeChunks.docId, docId)));
    for (let i = 0; i < chunks.length; i += 500)
      await tx.insert(knowledgeChunks).values(chunks.slice(i, i + 500).map((c, j) => ({
        orgId, docId, position: i + j, heading: c.heading || title, text: c.text })));
  }
  await tx.update(knowledgeDocs)
    .set({ title, contentHash, status: "ready", error: null, upload: null, refreshedAt: new Date() }).where(thisDoc);
}
