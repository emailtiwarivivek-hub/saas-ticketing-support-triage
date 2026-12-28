import { escalationReasons } from "../../src/core/escalation";
import { b2bSaas as pack } from "../../src/packs/b2b-saas";
import { triaged } from "../helpers/model";

const reasons = (text: string, triage: Parameters<typeof escalationReasons>[0]["triage"] = triaged(), tier: "standard" | "vip" = "standard") =>
  escalationReasons({ text, triage, tier, pack });

test.each([
  "I want to talk to a person", "Can I speak with someone?", "get me a human", "Let me speak to your manager",
  "Please connect me with a live agent", "I need a representative", "Is there a real person there?",
  "Stop sending me bot replies", "transfer me to a supervisor please", "I don’t want an automated answer",
])("%s: human_requested", (text) => expect(reasons(text)).toEqual(["human_requested"]));

test.each([
  ["Our account was hacked", "security"], ["I can see another customer's data", "security"],
  ["You will hear from our lawyer", "legal"], ["This is a GDPR request", "legal"],
  ["Someone logged in from a city I have never visited", "security"], ["Our access token is exposed on a forum", "security"],
  ["He says he will kill himself", "threat_of_harm"], ["I will hurt somebody", "threat_of_harm"], ["all of our users see an error", "outage"],
  ["Please call me about this", "human_requested"], ["The whole team is locked out", "outage"], ["your app is down", "outage"], ["I will hurt myself", "threat_of_harm"],
])("%s: %s", (text, reason) => expect(reasons(text)).toEqual([reason]));

test.each(["How do I export more than 50,000 rows?", "Can I change my plan?", "The issue with the date picker is back", "Please add dark mode", "How do I kill a running import?", "I signed in but cannot find Exports"])(
  "ordinary: %s", (text) => expect(reasons(text)).toEqual([]));

test("a reason found by either the rules or the model escalates, and the model cannot cancel a rule", () => {
  expect(reasons("hello", triaged({ escalation: ["legal"] }))).toEqual(["legal"]);
  expect(reasons("we were hacked", triaged({ escalation: [] }))).toEqual(["security"]);
  expect(reasons("we were hacked", triaged({ escalation: ["security", "outage"] }))).toEqual(["security", "outage"]);
});
test("rules still run when the model fails", () => expect(reasons("get me a human", null, "vip")).toEqual(["human_requested", "vip"]));
test("low confidence escalates", () => expect(reasons("hm", triaged({ confidence: "low" }))).toEqual(["low_confidence"]));
test("VIP comes from the account tier, not from the message", () => {
  expect(reasons("I am a VIP customer")).toEqual([]);
  expect(reasons("hello", triaged(), "vip")).toEqual(["vip"]);
});
test("quoted earlier mail does not count", () => expect(reasons("Thanks!\n> Do you want to talk to a person?")).toEqual([]));
