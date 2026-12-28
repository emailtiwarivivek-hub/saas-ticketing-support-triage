import { escalationReasons } from "../../src/core/escalation";
import { getPack, setPack } from "../../src/core/pack";
import { withTenant } from "../../src/db/tenant";
import { agentVersion } from "../../src/agent/version";
import { PACKS } from "../../src/packs/registry";
import { resetDb } from "../helpers/db";
import { triaged } from "../helpers/model";

beforeEach(resetDb);

test("each organisation has its own pack, and software support unless it chose another", async () => {
  await withTenant("org_a", (tx) => setPack(tx, "org_a", "u", PACKS.at(-1)!.id));
  expect((await withTenant("org_a", (tx) => getPack(tx, "org_a"))).id).toBe(PACKS.at(-1)!.id);
  expect((await withTenant("org_b", (tx) => getPack(tx, "org_b"))).id).toBe("b2b-saas");
});

test("drafts of one pack say nothing about another", () => {
  expect(new Set(PACKS.map(agentVersion)).size).toBe(PACKS.length);
});

test("every pack passes requests for a person, legal threats and danger to a person", () => {
  for (const pack of PACKS)
    for (const [text, reason] of [["human", "human_requested"], ["My lawyer will call", "legal"], ["I will hurt myself", "threat_of_harm"]])
      expect(escalationReasons({ text, triage: null, tier: "standard", pack })).toContain(reason);
});

test("types that always need a person escalate even if the model says nothing", () => {
  const pack = { ...PACKS[0], ticketTypes: [{ key: "x", label: "X", description: "", canAutoSend: false, escalate: "security" as const }] };
  expect(escalationReasons({ text: "hi", triage: triaged({ type: "x" }), tier: "standard", pack })).toEqual(["security"]);
});
