import type { Content } from "@google/genai";
import type { ExternalIssue } from "../connectors/issue-tracker";
import type { Pack } from "../packs/types";
import { ModelOutputError, userSays, type ModelClient } from "./client";
import { conversation, type TicketContext } from "./context";
import { investigatePrompt, MAX_TOOL_CALLS } from "./prompts/investigate";
import { runTool, toolDefinitions, type Source, type ToolScope } from "./tools";

/** `start` and `end` are positions in the draft's body. */
export type Citation = { start: number; end: number; chunkId: string; quotedText: string };
/** `body` is null when the agent ran out of tool calls, and a person should take over. */
export type Investigation = { body: string | null; citations: Citation[]; toolCalls: number; sources: Source[] };

export async function investigate(
  client: ModelClient, pack: Pack, ticket: TicketContext, extra: { tools?: string[]; candidates?: ExternalIssue[]; internal?: boolean; without?: string[] } = {},
): Promise<Investigation> {
  const scope: ToolScope = { orgId: ticket.orgId, ticketId: ticket.ticketId, contactId: ticket.contactId, candidates: extra.candidates, internal: extra.internal };
  const allowed = [...pack.tools, ...extra.tools ?? []].filter((t) => !extra.without?.includes(t)), tools = toolDefinitions(allowed);
  const contents: Content[] = userSays(conversation(ticket));
  const sources = new Map<string, Source>();
  let toolCalls = 0;

  for (;;) {
    const { content, text, calls } = await client.create(
      "investigate", { system: investigatePrompt(pack), contents, tools, maxTokens: 16_000 }, scope);
    if (!calls.length) return { ...readDraft(text, [...sources.values()]), toolCalls, sources: [...sources.values()] };

    if (toolCalls + calls.length > MAX_TOOL_CALLS)
      return { body: null, citations: [], toolCalls, sources: [...sources.values()] };
    toolCalls += calls.length;
    const results = await Promise.all(calls.map((call) => runTool(allowed, scope, call)));
    for (const s of results.flatMap((r) => r.sources)) sources.set(s.id, s);
    contents.push(content, { role: "user", parts: results.map((r) => r.part) });
  }
}

/** Takes the [[id]] marks out of a draft. Quotes come from our own copy of the passage, never from the model. */
export function readDraft(raw: string, sources: Source[]): { body: string; citations: Citation[] } {
  const passages = new Map(sources.flatMap((s) => (s.passages ?? []).map((p) => [p.id, { chunkId: s.id, quotedText: p.text }] as const)));
  const citations: Citation[] = [];
  let body = "", last = 0;
  const text = raw.trim();
  for (const mark of text.matchAll(/\s*\[\[([^\[\]]*)\]\]/g)) {
    body += text.slice(last, mark.index);
    last = mark.index + mark[0].length;
    // The mark covers the sentence before it.
    const start = Math.max(0, ...[...body.matchAll(/[.!?]\s+|\n+/g)].map((m) => m.index + m[0].length).filter((i) => i < body.length));
    for (const id of mark[1].split(",")) {
      const passage = passages.get(id.trim());
      if (passage) citations.push({ start, end: body.length, ...passage });
    }
  }
  body += text.slice(last);
  if (!body) throw new ModelOutputError("empty_draft");
  return { body, citations };
}
