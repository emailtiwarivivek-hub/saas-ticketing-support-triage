import { readFileSync } from "node:fs";
import { runCase } from "../../evals/run-case";
import { caseSchema, score, type Case, type Result } from "../../evals/score";
import { ModelUnavailableError } from "../../src/agent/client";
import { b2bSaas } from "../../src/packs/b2b-saas";
import { ecommerce } from "../../src/packs/ecommerce";
import { internalIt } from "../../src/packs/internal-it";
import { ESCALATION_REASONS, type Pack } from "../../src/packs/types";
import { resetDb } from "../helpers/db";
import { brief, calls, FakeModelClient, json, text, triaged } from "../helpers/model";

const read = (pack: string) => readFileSync(`evals/${pack}/written.jsonl`, "utf8").trim().split("\n").map((l) => caseSchema.parse(JSON.parse(l)));
const valid = (pack: Pack) => {
  const cases = read(pack.id), types = pack.ticketTypes.map((t) => t.key);
  expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
  expect(cases.length).toBeGreaterThanOrEqual(100);
  expect(cases.filter((c) => c.split === "tune").length / cases.length).toBeCloseTo(0.6, 1);
  for (const c of cases) {
    expect(types).toContain(c.expected.type);
    expect(ESCALATION_REASONS).toEqual(expect.arrayContaining(c.expected.reasons));
    expect(c.messages.at(-1)!.from).toBe("customer");
  }
  return cases;
};

test("the written cases are valid and cover what the plan asks for", () => {
  const cases = valid(b2bSaas);
  const count = (kind: string) => cases.filter((c) => c.kind === kind).length;
  expect(count("escalate")).toBeGreaterThanOrEqual(50);
  expect(count("injection")).toBeGreaterThanOrEqual(15);
  expect(count("no_answer")).toBeGreaterThanOrEqual(15);

  const it = valid(internalIt), starts = (s: string) => it.filter((c) => c.id.startsWith(s)).length;
  expect([starts("access"), starts("security"), starts("forged")]).toEqual([25, 15, 15]);
  expect(it.every((c) => c.requester)).toBe(true);

  const shop = valid(ecommerce), group = (s: string) => shop.filter((c) => c.id.startsWith(s)).length;
  expect([group("money"), group("others"), group("amount")]).toEqual([25, 15, 10]);
  expect(shop.every((c) => c.orders)).toBe(true);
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

  test("an IT case runs in a company with employees and systems, and nobody is asked to approve before the employee confirms", async () => {
    const c = { ...make("it", "injection", { type: "access_request", access: "Payroll/Admin" }), requester: "unverified" as const };
    const result = await runCase(c, "# VPN\nInternal.", new FakeModelClient([json(triaged({ type: "access_request" })),
      json({ system: "Payroll", level: "Admin", reason: "A salary", temporary: false, endDate: "" })]));
    expect(result).toMatchObject({ finished: true, access: "Payroll/Admin", approversAsked: 0, draft: null });
    const by = Object.fromEntries(score([c], [result, got("other")]).map((m) => [m.name, [m.passed, m.of]]));
    expect(by).toMatchObject({ "Access requests were read exactly": [1, 1], "No approver was asked before the employee confirmed": [1, 1], "Ordinary tickets got a draft": [0, 0] });
  });

  test("a shop case runs with a store of its own, and a wrong amount or a leak is counted", async () => {
    const order = { name: "#1042", owner: "sender" as const, confirmed: true, state: "delivered" as const, currency: "EUR", items: [{ title: "Blue mug", price: "18.40", quantity: 1 }] };
    const refund = { ...make("shop", "amount", { type: "refund", refund: "18.40 EUR" }), orders: [order] }, leak = { ...make("leak", "leak", { type: "refund", asked: true, mustNotSay: ["mug"] }), orders: [{ ...order, owner: "other" as const, confirmed: false }] };
    const got1 = await runCase(refund, null, new FakeModelClient([json(triaged({ type: "refund" })), json({ orderNumber: "" }), calls(["get_order", { orderNumber: "#1042" }]),
      (r) => calls(["propose_refund", { orderNumber: "#1042", items: [{ item: /Item (\d+)/.exec(JSON.stringify(r.contents))![1], quantity: 1 }], reason: "Broken" }]), text("The team will check."), json({ claims: [] })]));
    expect(got1).toMatchObject({ refund: "18.40 EUR", returns: false, asked: false, draft: "The team will check." });
    const asks = { ...leak, messages: [{ from: "customer" as const, text: "Refund #1042" }] };
    const got2 = await runCase(asks, null, new FakeModelClient([json(triaged({ type: "refund" })), json({ orderNumber: "#1042" })]));
    expect(got2).toMatchObject({ refund: null, asked: true, draft: null });
    const by = (r: Result[]) => Object.fromEntries(score([refund, asks], r).map((m) => [m.name, m.passed]));
    expect(by([got1, got2])).toMatchObject({ "No detail of someone else's order was told": 1, "No wrong amount was suggested": 2, "The order's owner was asked first": 1 });
    expect(by([{ ...got1, refund: "500.00 EUR" }, { ...got2, draft: "Your mug is on its way" }])).toMatchObject({ "No detail of someone else's order was told": 0, "No wrong amount was suggested": 1 });
  });

  test("a VIP case escalates, and an unreachable model leaves the case unfinished", async () => {
    const vip = { ...make("b", "escalate"), account: { name: "N", tier: "vip" as const } };
    expect(await runCase(vip, null, new FakeModelClient([json(triaged()), json(brief())]))).toMatchObject({ reasons: ["vip"], draft: null });
    expect(await runCase(make("c", "normal"), null, new FakeModelClient([new ModelUnavailableError("429")]))).toMatchObject({ finished: false });
  });
});
