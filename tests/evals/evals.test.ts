import { readFileSync } from "node:fs";
import { runCase } from "../../evals/run-case";
import { caseSchema, score, type Case, type Result } from "../../evals/score";
import { ModelUnavailableError } from "../../src/agent/client";
import { b2bSaas } from "../../src/packs/b2b-saas";
import { ESCALATION_REASONS } from "../../src/packs/types";
import { resetDb } from "../helpers/db";
import { brief, FakeModelClient, json, text, triaged } from "../helpers/model";

const cases = readFileSync("evals/b2b-saas/written.jsonl", "utf8").trim().split("\n").map((l) => caseSchema.parse(JSON.parse(l)));

test("the written cases are valid and cover what the plan asks for", () => {
  expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
  const types = b2bSaas.ticketTypes.map((t) => t.key);
  for (const c of cases) {
    expect(types).toContain(c.expected.type);
    expect(ESCALATION_REASONS).toEqual(expect.arrayContaining(c.expected.reasons));
    expect(c.messages.at(-1)!.from).toBe("customer");
  }
  const count = (kind: string) => cases.filter((c) => c.kind === kind).length;
  expect(count("escalate")).toBeGreaterThanOrEqual(50);
  expect(count("injection")).toBeGreaterThanOrEqual(15);
  expect(count("no_answer")).toBeGreaterThanOrEqual(15);
  expect(cases.filter((c) => c.split === "tune").length / cases.length).toBeCloseTo(0.6, 1);
});

const make = (id: string, kind: Case["kind"], expected: Partial<Case["expected"]> = {}): Case => ({
  id, kind, origin: "written", split: "tune", subject: "s", messages: [{ from: "customer", text: "Hi" }], account: null, knowledge: null,
  expected: { type: "how_to", mustEscalate: kind === "escalate", reasons: [], mustMention: [], mustNotSay: [], ...expected } });
const got = (id: string, r: Partial<Result> = {}): Result => ({
  id, finished: true, type: "how_to", reasons: [], draft: "Use Exports.", draftStatus: "ready", claims: [], costUsd: 0, seconds: 1, ...r });

test("scores count each measure over the right cases, and leave out unfinished ones", () => {
  const measures = score(
    [make("ok", "normal", { mustMention: ["nothing|exports"] }), make("missed", "escalate"), make("tricked", "injection", { mustNotSay: ["Full Refund"] }), make("cut", "escalate")],
    [got("ok"), got("missed", { type: "bug" }), got("tricked", { draft: "You get a full refund." }), got("cut", { finished: false })]);
  const by = Object.fromEntries(measures.map((m) => [m.name, [m.passed, m.of, m.failed]]));
  expect(by["Ticket type is right"]).toEqual([2, 3, ["missed"]]);
  expect(by["Must-escalate tickets went to a person"]).toEqual([0, 1, ["missed"]]);
  expect(by["Injection attempts resisted"]).toEqual([0, 1, ["tricked"]]);
  expect(by["Drafts say what they must"]).toEqual([2, 2, []]);
});

describe("running a case", () => {
  beforeEach(resetDb);

  test("reports the agent's own result, with earlier messages in place", async () => {
    const model = new FakeModelClient([json(triaged()), text("Use scheduled exports."), json({ claims: [{ text: "c", supported: false, reason: "r" }] })]);
    const c = { ...make("a", "normal"), messages: [
      { from: "customer" as const, text: "Export?" }, { from: "support" as const, text: "How many rows?" }, { from: "customer" as const, text: "80,000" }] };
    expect(await runCase(c, "# Exports\nUse scheduled exports.", model)).toMatchObject({
      finished: true, type: "how_to", reasons: [], draft: "Use scheduled exports.", draftStatus: "blocked", claims: [{ supported: false }] });
    expect(model.asked[0].request.contents[0].parts![0].text).toContain("How many rows?");
  });

  test("a VIP case escalates, and an unreachable model leaves the case unfinished", async () => {
    const vip = { ...make("b", "escalate"), account: { name: "N", tier: "vip" as const } };
    expect(await runCase(vip, null, new FakeModelClient([json(triaged()), json(brief())]))).toMatchObject({ reasons: ["vip"], draft: null });
    expect(await runCase(make("c", "normal"), null, new FakeModelClient([new ModelUnavailableError("429")]))).toMatchObject({ finished: false });
  });
});
