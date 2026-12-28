import { gate, type GateInput } from "../../src/core/gate";

const good: GateInput = {
  mode: "auto", canAutoSend: true, typeUnchanged: true, triage: { confidence: "high", sentiment: "calm" }, escalationReasons: [], checksPass: true, citations: 1,
  openProposals: 0, tier: "standard", status: "new", automaticReplies: 0, withinBudget: true, stopped: false };

test("a reply that meets every rule may go out", () => {
  expect(gate(good)).toEqual([]);
  expect(gate({ ...good, status: "open", triage: { confidence: "high", sentiment: "frustrated" } })).toEqual([]);
});

test.each<[string, Partial<GateInput>]>([
  ["off", { mode: "approve" }], ["type never allowed", { canAutoSend: false }], ["type changed", { typeUnchanged: false }],
  ["unclear", { triage: { confidence: "low", sentiment: "calm" } }], ["angry", { triage: { confidence: "high", sentiment: "angry" } }],
  ["escalated", { escalationReasons: ["legal"] }], ["VIP", { tier: "vip" }], ["unsupported claim", { checksPass: false }], ["no citation", { citations: 0 }],
  ["open action", { openProposals: 1 }], ["pending", { status: "pending" }], ["solved", { status: "solved" }],
  ["already answered", { automaticReplies: 1 }], ["no money left", { withinBudget: false }], ["global stop", { stopped: true }],
])("%s alone prevents it", (_name, change) => {
  expect(gate({ ...good, ...change })).toHaveLength(1);
});

test("without triage nothing goes out", () => {
  expect(gate({ ...good, triage: null })).not.toEqual([]);
});
