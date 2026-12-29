import { z } from "zod";
import { withTenant } from "../../db/tenant";
import { searchKnowledge } from "../../knowledge/search";
import type { AgentTool, Source } from ".";

export const searchKnowledgeTool: AgentTool<{ query: string }> = {
  name: "search_knowledge",
  description: "Searches the company's help articles by keyword. This is the only source for facts about the product. Use a few specific words, and try other words if nothing useful comes back. Each passage has an id to cite.",
  input: z.strictObject({ query: z.string() }),
  async run({ orgId, internal }, { query }) {
    const hits = await withTenant(orgId, (tx) => searchKnowledge(tx, orgId, query, { internal }));
    if (!hits.length) return { content: "No articles found.", sources: [] };
    const sources = hits.map((h) => ({
      id: h.chunkId, kind: "knowledge" as const, label: h.heading, text: h.text, title: h.title,
      // Short ids are easier to copy exactly. Paragraphs are separate, so a citation can point at one.
      passages: h.text.split(/\n\n+/).filter((p) => p.trim()).map((text, i) => ({ id: `${h.chunkId.slice(0, 8)}-${i + 1}`, text })),
    } satisfies Source & { title: string }));
    return { content: sources.map((s) => ({ article: s.title, section: s.label, passages: s.passages })), sources };
  },
};
