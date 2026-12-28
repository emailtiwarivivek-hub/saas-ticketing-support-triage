import { ESCALATION_REASONS, type EscalationReason, type Pack, type Triage } from "../packs/types";

/** Every reason a person must handle this. The model can add reasons, but never remove one a rule found. */
export function escalationReasons(input: {
  text: string; triage: Triage | null; tier: "standard" | "vip"; pack: Pack;
}): EscalationReason[] {
  // Quoted lines are usually our own earlier words.
  const text = input.text.replace(/^\s*>.*$/gm, "").replaceAll("’", "'");
  const found = new Set<EscalationReason>(input.triage?.escalation);
  for (const { reason, pattern } of input.pack.escalationPatterns) if (pattern.test(text)) found.add(reason);
  const always = input.pack.ticketTypes.find((t) => t.key === input.triage?.type)?.escalate;
  if (always) found.add(always);
  if (input.tier === "vip") found.add("vip");
  if (input.triage?.confidence === "low") found.add("low_confidence");
  return ESCALATION_REASONS.filter((r) => found.has(r));
}
