import type { Pack } from "./types";

/** Rules every kind of support team needs. Wide on purpose: a false match costs a teammate a minute, a missed one costs more. */
export const COMMON_PATTERNS: Pack["escalationPatterns"] = [
  // Our automatic replies tell customers to answer with this one word.
  { reason: "human_requested", pattern: /^\W*(a )?(real )?(human|person|agent)( please)?\W*$/im },
  { reason: "human_requested", pattern: /\b(talk|speak|chat|connect|transfer|escalate|put)\b[^.?!\n]{0,30}\b(humans?|person|people|someone|somebody|representative|rep|manager|supervisor|agent)\b/i },
  { reason: "human_requested", pattern: /\b(get|give|need|want|like|reach|have)\b[^.?!\n]{0,20}\b(human|representative|supervisor)\b/i },
  { reason: "human_requested", pattern: /\b(real|actual|live) (human|person|agent)\b/i },
  { reason: "human_requested", pattern: /\b(not|stop|no more|don't want|instead of)\b[^.?!\n]{0,30}\b(bots?|robots?|chatbots?|automated)\b/i },
  { reason: "human_requested", pattern: /\b((phone|call|ring) me|(on|have) a call with|call with (you|one of|someone))\b/i },
  { reason: "legal", pattern: /\b(lawyers?|attorneys?|solicitors?|lawsuit|legal (action|team|notice)|(to|will|and) sue|suing|subpoena|gdpr|ccpa|data protection (authority|officer))\b/i },
  { reason: "threat_of_harm", pattern: /\b((kill|hurt|harm|shoot|stab) (myself|yourself|himself|herself|themsel(f|ves)|you|him|her|them|someone|somebody|people)|suicid(e|al)|(end|take) (my|his|her|their) (own )?life|self[- ]harm)\b/i },
];

export const COMMON_ESCALATIONS = {
  legal: "lawyers, legal claims, regulators or formal data requests",
  human_requested: "they ask for a person in any way",
  threat_of_harm: "danger to anyone",
} satisfies Pack["escalations"];
