import type { Priority } from "../core/types";

export const ESCALATION_REASONS = [
  "security", "legal", "outage", "human_requested", "vip", "threat_of_harm", "low_confidence",
] as const;
export type EscalationReason = (typeof ESCALATION_REASONS)[number];
export const REASON_LABELS: Record<EscalationReason, string> = {
  security: "security", legal: "legal", outage: "possible outage", human_requested: "asked for a person", vip: "VIP customer",
  threat_of_harm: "someone may be in danger", low_confidence: "the request was unclear",
};
export type TicketType = { key: string; label: string; description: string; canAutoSend: boolean };

/** What differs between kinds of support team. */
export interface Pack {
  id: "b2b-saas" | "internal-it" | "ecommerce";
  ticketTypes: TicketType[];
  escalationPatterns: { reason: EscalationReason; pattern: RegExp }[];
  /** Ticket type -> facts needed to solve it. */
  requiredFields: Record<string, string[]>;
  /** Read-only tools the agent may use. */
  tools: string[];
  /** Changes that may be proposed. A person approves each one. */
  actions: string[];
}

export type Triage = {
  type: string; priority: Priority; sentiment: "calm" | "frustrated" | "angry";
  missingFields: string[]; escalation: EscalationReason[]; confidence: "high" | "low"; summary: string;
};
