import { z } from "zod";
import { PRIORITIES } from "../core/types";
import type { EscalationReason, Pack, Triage } from "../packs/types";
import { createJson, type ModelClient } from "./client";
import { conversation, type TicketContext } from "./context";
import { triagePrompt } from "./prompts/triage";

export function triage(client: ModelClient, pack: Pack, ticket: TicketContext): Promise<Triage> {
  const schema = z.object({
    type: z.enum(pack.ticketTypes.map((t) => t.key)),
    priority: z.enum(PRIORITIES),
    sentiment: z.enum(["calm", "frustrated", "angry"]),
    missingFields: z.array(z.enum([...new Set(Object.values(pack.requiredFields).flat())])),
    escalation: z.array(z.enum(Object.keys(pack.escalations) as EscalationReason[])),
    confidence: z.enum(["high", "low"]),
    summary: z.string(),
  });
  return createJson(client, "triage", schema, {
    maxTokens: 8000, system: triagePrompt(pack), user: conversation(ticket),
  }, ticket);
}
