import type { Priority } from "../core/types";

export const ESCALATION_REASONS = [
  "security", "legal", "outage", "human_requested", "vip", "threat_of_harm", "low_confidence", "unverified", "payment_dispute", "product_safety",
] as const;
export type EscalationReason = (typeof ESCALATION_REASONS)[number];
export const REASON_LABELS: Record<EscalationReason, string> = {
  security: "security", legal: "legal", outage: "possible outage", human_requested: "asked for a person", vip: "VIP customer",
  threat_of_harm: "someone may be in danger", low_confidence: "the request was unclear",
  unverified: "we do not know who wrote this", payment_dispute: "payment dispute", product_safety: "a product may be unsafe",
};
/** `escalate`: a person always handles this type, for that reason. */
export type TicketType = { key: string; label: string; description: string; canAutoSend: boolean; escalate?: EscalationReason;
  /** Only for someone whose identity is certain. Needs `directory`. */
  identity?: true;
  /** Which order it is about must be known. "change": only its confirmed owner may ask for it. */
  order?: "look" | "change";
  /** A fixed text that an employee gets at once. Not written by AI. */
  notice?: string };

/** What differs between kinds of support team. */
export interface Pack {
  id: "b2b-saas" | "internal-it" | "ecommerce";
  label: string;
  /** Completes "You sort support tickets for". */
  audience: string;
  ticketTypes: TicketType[];
  /** The people who write are employees, listed in core/directory.ts. */
  directory?: true;
  escalationPatterns: { reason: EscalationReason; pattern: RegExp }[];
  /** What the model may escalate for, and when. */
  escalations: Partial<Record<EscalationReason, string>>;
  /** Extra rules for drafts. */
  draftRules: string[];
  /** Ticket type -> facts needed to solve it. */
  requiredFields: Record<string, string[]>;
  /** Read-only tools the agent may use. */
  tools: string[];
  /** Changes that may be proposed. A person approves each one. */
  actions: string[];
  /** Ticket types where a sudden rise often has one cause. */
  spikes?: string[];
}

export type Triage = {
  type: string; priority: Priority; sentiment: "calm" | "frustrated" | "angry";
  missingFields: string[]; escalation: EscalationReason[]; confidence: "high" | "low"; summary: string;
};
