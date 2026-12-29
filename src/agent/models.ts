import { ThinkingLevel } from "@google/genai";
import { env } from "../env";

export type Step = "triage" | "investigate" | "check" | "handoff" | "match" | "thanks" | "access" | "order";
type Price = { input: number; cacheRead: number; output: number };

/** US dollars per million tokens on the paid tier, checked 2026-12-28: https://ai.google.dev/gemini-api/docs/pricing */
export const PRICES: Record<string, Price> = {
  "gemini-helium": { input: 1.5, cacheRead: 0.075, output: 7.5 },
};

export const MODEL = env.MODEL;
// Found at start, not after a call has been paid for.
if (!PRICES[MODEL]) throw new Error(`MODEL=${MODEL} has no price. Add it to src/agent/models.ts.`);

export const THINKING: Record<Step, ThinkingLevel> = {
  triage: ThinkingLevel.LOW, investigate: ThinkingLevel.MEDIUM, check: ThinkingLevel.MEDIUM, handoff: ThinkingLevel.LOW,
  match: ThinkingLevel.LOW, thanks: ThinkingLevel.LOW, access: ThinkingLevel.LOW, order: ThinkingLevel.LOW,
};
