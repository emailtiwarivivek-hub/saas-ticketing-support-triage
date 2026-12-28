import { and, eq } from "drizzle-orm";
import { knowledgeDocs } from "../db/schema";
import { withTenant } from "../db/tenant";
import { fetchPage, ImportError } from "../knowledge/fetch-url";
import { saveText } from "../knowledge/import";
import { readHtml, readPdf } from "../knowledge/read";
import type { Jobs } from "./queue";

export async function importDocJob({ orgId, docId }: Jobs["import-doc"], _last?: boolean, fetcher = fetchPage): Promise<void> {
  const thisDoc = and(eq(knowledgeDocs.orgId, orgId), eq(knowledgeDocs.id, docId));
  const load = { source: knowledgeDocs.source, origin: knowledgeDocs.origin, upload: knowledgeDocs.upload };
  try {
    const [doc] = await withTenant(orgId, (tx) => tx.select(load).from(knowledgeDocs).where(thisDoc));
    if (!doc) return;
    if (doc.source === "url") {
      const page = await fetcher(doc.origin);
      const { title, text } = page.contentType.includes("html") ? readHtml(page.text) : { title: "", text: page.text };
      return await withTenant(orgId, (tx) => saveText(tx, orgId, docId, title || doc.origin, text));
    }
    await withTenant(orgId, async (tx) => {
      // Read again under a lock: a newer upload may have replaced this one.
      const [{ upload }] = await tx.select(load).from(knowledgeDocs).where(thisDoc).for("update");
      if (!upload) return;
      const text = doc.source === "pdf" ? await readPdf(upload) : upload.toString("utf8");
      await saveText(tx, orgId, docId, doc.origin, text);
    });
  } catch (e) {
    if (!(e instanceof ImportError)) throw e;
    // Chunks from an earlier successful import stay in use.
    await withTenant(orgId, (tx) =>
      tx.update(knowledgeDocs).set({ status: "failed", error: e.message, upload: null }).where(thisDoc));
  }
}
