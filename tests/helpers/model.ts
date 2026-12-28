import type { Part } from "@google/genai";
import type { ModelAnswer, ModelClient, ModelRequest, RunContext } from "../../src/agent/client";
import type { Step } from "../../src/agent/models";
import type { Triage } from "../../src/packs/types";

type Reply = ModelAnswer | Error | ((request: ModelRequest) => ModelAnswer | Promise<ModelAnswer>);

const answer = (parts: Part[], text = "") =>
  ({ content: { role: "model", parts }, text, calls: parts.flatMap((p) => p.functionCall ?? []) });
export const text = (body: string, thought?: string): ModelAnswer =>
  answer([...(thought ? [{ text: thought, thought: true }] : []), { text: body }], body);
export const json = (value: unknown) => text(JSON.stringify(value));
export const calls = (...tools: [name: string, args: unknown][]): ModelAnswer => answer(tools.map(([name, args], i) =>
  ({ functionCall: { id: `call_${i}`, name, args: args as Record<string, unknown> }, thoughtSignature: "c2ln" })));
export const triaged = (change: Partial<Triage> = {}): Triage => ({
  type: "how_to", priority: "normal", sentiment: "calm", missingFields: [], escalation: [], confidence: "high",
  summary: "Wants to know the export limit.", ...change });
export const brief = (change = {}) => ({
  problem: "p", customerWants: "w", tried: [], evidence: [], nextStep: "n", missing: [], ...change });

/** Answers from a script, one reply per call, and keeps what it was asked. */
export class FakeModelClient implements ModelClient {
  asked: { step: Step; request: ModelRequest; ctx: RunContext }[] = [];
  constructor(private script: Reply[]) {}
  async create(step: Step, request: ModelRequest, ctx: RunContext) {
    this.asked.push({ step, request: structuredClone(request), ctx });
    const next = this.script.shift();
    if (!next) throw new Error(`No reply scripted for ${step}`);
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next(request) : next;
  }
  get steps() { return this.asked.map((a) => a.step); }
}
