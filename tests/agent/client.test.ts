import { GoogleGenAI } from "@google/genai";
import { BudgetExceededError, GeminiModelClient, ModelOutputError, ModelUnavailableError, userSays } from "../../src/agent/client";
import { costUsd } from "../../src/agent/cost";
import { setLimit } from "../../src/core/budget";
import { agentRuns, spendReservations } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { resetDb } from "../helpers/db";
import { ticketFrom } from "../helpers/tickets";

beforeEach(resetDb);

function client(...responses: { status: number; body: unknown }[]) {
  const sent: { url: string; body: Record<string, unknown> }[] = [];
  const sdk = new GoogleGenAI({ apiKey: "test", httpOptions: {
    retryOptions: { attempts: 3, initialDelay: 0.001, maxDelay: 0.002 },
    fetch: async (url: unknown, init?: RequestInit) => {
      sent.push({ url: String(url), body: JSON.parse(String(init!.body)) });
      const { status, body } = responses.length > 1 ? responses.shift()! : responses[0];
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    },
  } });
  return { model: new GeminiModelClient(sdk), sent };
}
const request = { system: "s", maxTokens: 100, contents: userSays("SECRET ticket text") };
const nowhere = { orgId: "org_a", ticketId: null };
const runs = () => withTenant("org_a", (tx) => tx.select().from(agentRuns));
const failure = (status: number) => ({ status, body: { error: { code: status, message: "SECRET", status: "X" } } });
const success = (finishReason = "STOP", usageMetadata = {}) => ({ status: 200, body: {
  candidates: [{ finishReason, content: { role: "model", parts: [{ text: "PRIVATE", thought: true }, { text: "SECRET reply", thoughtSignature: "c2ln" }] } }], usageMetadata } });

test("each call records tokens, cost and duration, but no ticket text", async () => {
  const { ticketId } = await ticketFrom("SECRET");
  const { model, sent } = client(success("STOP", { promptTokenCount: 3000, cachedContentTokenCount: 2000, candidatesTokenCount: 200, thoughtsTokenCount: 300 }));
  const answer = await model.create("investigate", { ...request, schema: { type: "object" } }, { orgId: "org_a", ticketId });
  expect(answer).toMatchObject({ text: "SECRET reply", calls: [], content: { parts: [{}, { thoughtSignature: "c2ln" }] } });
  expect(sent[0].url).toContain("models/gemini-helium:generateContent");
  expect(sent[0].url).not.toContain("key=");
  expect(sent[0].body).toMatchObject({ generationConfig: {
    maxOutputTokens: 100, thinkingConfig: { thinkingLevel: "MEDIUM" }, responseMimeType: "application/json", responseJsonSchema: { type: "object" } } });
  const [run] = await runs();
  expect(run).toMatchObject({
    ticketId, step: "investigate", model: "gemini-helium", inputTokens: 1000, cacheReadTokens: 2000, outputTokens: 500,
    costUsd: "0.005400", outcome: "ok", errorCode: null });
  expect(run.durationMs).toBeGreaterThanOrEqual(0);
  expect(JSON.stringify(run)).not.toContain("SECRET");
});

test("cost matches a hand-calculated example", () => {
  expect(costUsd("gemini-helium", { input: 10_000, cacheRead: 20_000, output: 1_000 })).toBeCloseTo(0.015 + 0.0015 + 0.0075, 10);
  expect(() => costUsd("other", { input: 1, cacheRead: 0, output: 0 })).toThrow("No price");
});

test.each([429, 500, 503])("%i retries, then throws ModelUnavailableError", async (status) => {
  const { model, sent } = client(failure(status));
  await expect(model.create("triage", request, nowhere)).rejects.toThrow(ModelUnavailableError);
  expect(sent).toHaveLength(3);
  expect(await runs()).toEqual([expect.objectContaining({ outcome: "unavailable", errorCode: String(status), costUsd: "0.000000" })]);
});

test("a short outage is retried without anyone noticing, and a bad request is not retried", async () => {
  const flaky = client(failure(503), success());
  await flaky.model.create("triage", request, nowhere);
  expect(flaky.sent).toHaveLength(2);
  const bad = client(failure(400));
  await expect(bad.model.create("triage", request, nowhere)).rejects.toThrow(ModelUnavailableError);
  expect(bad.sent).toHaveLength(1);
  expect((await runs()).map((r) => r.outcome).sort()).toEqual(["error", "ok"]);
});

test("an unreachable service throws ModelUnavailableError", async () => {
  // Test settings point at a port where nothing listens.
  const model = new GeminiModelClient(new GoogleGenAI({ apiKey: "test", httpOptions: { retryOptions: { attempts: 1 } } }));
  await expect(model.create("triage", request, nowhere)).rejects.toThrow(ModelUnavailableError);
  expect(await runs()).toEqual([expect.objectContaining({ outcome: "unavailable" })]);
});

test.each(["SAFETY", "MAX_TOKENS", "MALFORMED_FUNCTION_CALL"])("%s throws ModelOutputError", async (stop) => {
  await expect(client(success(stop)).model.create("check", request, nowhere)).rejects.toThrow(ModelOutputError);
  expect(await runs()).toEqual([expect.objectContaining({ outcome: "bad_output", errorCode: stop })]);
});

test("a blocked prompt throws ModelOutputError", async () => {
  const { model } = client({ status: 200, body: { promptFeedback: { blockReason: "PROHIBITED_CONTENT" } } });
  await expect(model.create("check", request, nowhere)).rejects.toThrow("PROHIBITED_CONTENT");
});

test("at the spending limit nothing is sent, and a finished or failed call holds no money", async () => {
  const { model, sent } = client(success(), failure(400), success());
  await model.create("triage", request, nowhere);
  await expect(model.create("triage", request, nowhere)).rejects.toThrow(ModelUnavailableError);
  expect(await withTenant("org_a", (tx) => tx.select().from(spendReservations))).toEqual([]);
  await withTenant("org_a", (tx) => setLimit(tx, "org_a", "user_1", 0));
  await expect(model.create("triage", request, nowhere)).rejects.toThrow(BudgetExceededError);
  expect(sent).toHaveLength(2);
});
