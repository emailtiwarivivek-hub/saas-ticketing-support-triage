import type { FunctionCall, FunctionDeclaration, Part } from "@google/genai";
import { z } from "zod";
import { jsonSchema } from "../client";
import { findSimilarTickets } from "./find-similar";
import { getAccount } from "./get-account";
import { getOrder } from "./get-order";
import type { ExternalIssue } from "../../connectors/issue-tracker";
import { listSystemsTool } from "./list-systems";
import { proposeAction } from "./propose-action";
import { proposeRefundTool, proposeReturnTool } from "./propose-order-change";
import { searchKnowledgeTool } from "./search-knowledge";

/** Always built by the server, never from anything the model wrote. */
export type ToolScope = { orgId: string; ticketId: string; contactId: string;
  /** Whether articles meant only for employees may be used. */
  internal?: boolean; candidates?: ExternalIssue[] };
/** Something a tool showed the model. `passages` are the parts a draft can cite. */
export type Source = {
  id: string; kind: "knowledge" | "account" | "similar"; label: string; text: string; passages?: { id: string; text: string }[];
};
export type ToolResult = { content: unknown; sources: Source[] };
export type AgentTool<I> = {
  name: string; description: string; input: z.ZodType<I>; run(scope: ToolScope, input: I): Promise<ToolResult>;
};

const TOOLS = [searchKnowledgeTool, getAccount, findSimilarTickets, listSystemsTool, proposeAction, getOrder, proposeRefundTool, proposeReturnTool] as AgentTool<unknown>[];
const allowed = (names: string[]) => TOOLS.filter((t) => names.includes(t.name));

export const toolDefinitions = (names: string[]): FunctionDeclaration[] => allowed(names).map((t) =>
  ({ name: t.name, description: t.description, parametersJsonSchema: jsonSchema(t.input) }));

export async function runTool(names: string[], scope: ToolScope, call: FunctionCall): Promise<{ part: Part; sources: Source[] }> {
  const respond = (response: Record<string, unknown>, sources: Source[] = []) =>
    ({ part: { functionResponse: { id: call.id, name: call.name, response } }, sources });
  const tool = allowed(names).find((t) => t.name === call.name);
  if (!tool) return respond({ error: "There is no such tool." });
  const input = tool.input.safeParse(call.args ?? {});
  if (!input.success) return respond({ error: "Invalid arguments." });
  const { content, sources } = await tool.run(scope, input.data);
  return respond({ result: content }, sources);
}
