import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { knowledgeChunks, knowledgeDocs } from "../db/schema";
import type { Tx } from "../db/tenant";

export type KnowledgeHit = {
  chunkId: string; docId: string; title: string; heading: string; text: string; url: string | null;
};

export async function searchKnowledge(tx: Tx, orgId: string, query: string, { limit = 6, internal = false } = {}): Promise<KnowledgeHit[]> {
  const words = query.replaceAll("\0", " ").toWellFormed().slice(0, 500);
  const search = (q: SQL) => tx.select({
    chunkId: knowledgeChunks.id, docId: knowledgeDocs.id, title: knowledgeDocs.title, heading: knowledgeChunks.heading,
    text: knowledgeChunks.text, url: sql<string | null>`case when ${knowledgeDocs.source} = 'url' then ${knowledgeDocs.origin} end`,
  }).from(knowledgeChunks)
    .innerJoin(knowledgeDocs, and(eq(knowledgeDocs.orgId, knowledgeChunks.orgId), eq(knowledgeDocs.id, knowledgeChunks.docId)))
    .where(and(eq(knowledgeChunks.orgId, orgId), internal ? undefined : eq(knowledgeDocs.audience, "public"), sql`${knowledgeChunks.search} @@ ${q}`))
    .orderBy(desc(sql`ts_rank_cd(${knowledgeChunks.search}, ${q})`), knowledgeChunks.position).limit(limit);

  const everyWord = await search(sql`websearch_to_tsquery('english', ${words})`);
  if (everyWord.length) return everyWord;
  return search(sql`replace(plainto_tsquery('english', ${words})::text, '&', '|')::tsquery`);
}
