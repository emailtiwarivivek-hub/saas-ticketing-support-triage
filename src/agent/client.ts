import { ApiError, FinishReason, GoogleGenAI, type Content, type FunctionCall, type FunctionDeclaration } from "@google/genai";
import { z } from "zod";
import { reserve, settle } from "../core/budget";
import { agentRuns } from "../db/schema";
import { withTenant } from "../db/tenant";
import { env } from "../env";
import { costUsd, maxCostUsd } from "./cost";
import { MODEL, THINKING, type Step } from "./models";

export type RunContext = { orgId: string; ticketId: string | null };
export type ModelRequest = {
  system: string; contents: Content[]; maxTokens: number; tools?: FunctionDeclaration[]; schema?: Record<string, unknown>;
};
/** `content` goes back unchanged in the next request: it holds signatures the model needs. */
export type ModelAnswer = { content: Content; text: string; calls: FunctionCall[] };
export interface ModelClient {
  create(step: Step, request: ModelRequest, ctx: RunContext): Promise<ModelAnswer>;
}

/** The model could not be reached. Trying again later can help. */
export class ModelUnavailableError extends Error { override name = "ModelUnavailableError"; }
/** A spending limit is reached. A later try can work, after calls in progress turn out cheaper or an admin raises the limit. */
export class BudgetExceededError extends ModelUnavailableError { override name = "BudgetExceededError"; }
/** The model answered, but not with something we can use. */
export class ModelOutputError extends Error { override name = "ModelOutputError"; }

export const userSays = (text: string): Content[] => [{ role: "user", parts: [{ text }] }];

/** Calls Gemini, and records every call without its text. */
export class GeminiModelClient implements ModelClient {
  constructor(private sdk?: GoogleGenAI) {}

  async create(step: Step, request: ModelRequest, ctx: RunContext): Promise<ModelAnswer> {
    const reservation = await reserve(ctx.orgId, ctx.ticketId, maxCostUsd(MODEL, request));
    if (!reservation) throw new BudgetExceededError();
    const started = performance.now();
    const record = (run: Partial<typeof agentRuns.$inferInsert> & Pick<typeof agentRuns.$inferInsert, "outcome">) =>
      withTenant(ctx.orgId, async (tx) => {
        await tx.insert(agentRuns).values({
          orgId: ctx.orgId, ticketId: ctx.ticketId, step, model: MODEL, durationMs: Math.round(performance.now() - started), ...run });
        await settle(tx, ctx.orgId, reservation, Number(run.costUsd ?? 0));
      });

    let response;
    try {
      if (!this.sdk && !env.GEMINI_API_KEY) throw new Error("no key");
      this.sdk ??= new GoogleGenAI({ apiKey: env.GEMINI_API_KEY, httpOptions: { timeout: 90_000, retryOptions: { attempts: 3 } } });
      response = await this.sdk.models.generateContent({
        model: MODEL, contents: request.contents,
        config: {
          systemInstruction: request.system, maxOutputTokens: request.maxTokens, thinkingConfig: { thinkingLevel: THINKING[step] },
          ...(request.tools && { tools: [{ functionDeclarations: request.tools }] }),
          ...(request.schema && { responseMimeType: "application/json", responseJsonSchema: request.schema }),
        },
      });
    } catch (e) {
      const status = e instanceof ApiError ? e.status : undefined;
      const ourFault = status !== undefined && status < 500 && ![408, 429].includes(status);
      // Only the status or type: the message could quote the ticket.
      const errorCode = status ? String(status) : e instanceof Error ? e.name : "unknown";
      await record({ outcome: ourFault ? "error" : "unavailable", errorCode });
      throw new ModelUnavailableError(errorCode);
    }
    const u = response.usageMetadata, cacheRead = u?.cachedContentTokenCount ?? 0;
    const tokens = {
      input: (u?.promptTokenCount ?? 0) - cacheRead, cacheRead, output: (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0) };
    const [candidate] = response.candidates ?? [];
    const stop = candidate?.finishReason ?? response.promptFeedback?.blockReason ?? "no_answer";
    const usable = stop === FinishReason.STOP && candidate.content?.parts;
    await record({
      inputTokens: tokens.input, cacheReadTokens: cacheRead, outputTokens: tokens.output, costUsd: costUsd(MODEL, tokens).toFixed(6),
      outcome: usable ? "ok" : "bad_output", errorCode: usable ? null : stop,
    });
    if (!usable) throw new ModelOutputError(stop);
    const parts = candidate.content!.parts!;
    return {
      content: candidate.content!, text: parts.filter((p) => p.text && !p.thought).map((p) => p.text).join(""),
      calls: parts.flatMap((p) => p.functionCall ?? []),
    };
  }
}

export function jsonSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema);
  delete json.$schema;
  return json;
}

/** Asks for an answer in the shape of `schema`. */
export async function createJson<T extends z.ZodType>(
  client: ModelClient, step: Step, schema: T, request: Pick<ModelRequest, "system" | "maxTokens"> & { user: string }, ctx: RunContext,
): Promise<z.infer<T>> {
  const { system, maxTokens, user } = request;
  const { text } = await client.create(step, { system, maxTokens, contents: userSays(user), schema: jsonSchema(schema) }, ctx);
  let data: unknown;
  try { data = JSON.parse(text); } catch { throw new ModelOutputError("not_json"); }
  const result = schema.safeParse(data);
  if (!result.success) throw new ModelOutputError("wrong_shape");
  return result.data;
}
