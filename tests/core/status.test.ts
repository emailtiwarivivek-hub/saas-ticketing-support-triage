import { nextStatus } from "../../src/core/status";

test.each([
  ["new", "agent_reply", "pending"], ["open", "agent_reply", "pending"],
  ["solved", "agent_reply", "pending"], ["pending", "customer_message", "open"],
  ["solved", "customer_message", "open"], ["new", "customer_message", "new"],
  ["solved", "automated_message", "solved"], ["solved", "customer_confirmation", "solved"], ["pending", "automated_message", "pending"],
  ["open", "mark_solved", "solved"], ["solved", "reopen", "open"],
] as const)("%s + %s -> %s", (from, event, to) => expect(nextStatus(from, event)).toBe(to));
