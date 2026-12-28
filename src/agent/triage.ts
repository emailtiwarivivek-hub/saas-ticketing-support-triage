import { z } from "zod";
import { PRIORITIES } from "../core/types";
import type { Pack, Triage } from "../packs/types";
import { createJson, type ModelClient } from "./client";
import { conversation, type TicketContext } from "./context";
import { triagePrompt } from "./prompts/triage";

export function triage(client: ModelClient, pack: Pack, ticket: TicketContext): Promise<Triage> {
  const schema = z.object({
    type: z.enum(pack.ticketTypes.map((t) => t.key)),
    priority: z.enum(PRIORITIES),
    sentiment: z.enum(["calm", "frustrated", "angry"]),
    missingFields: z.array(z.enum([...new Set(Object.values(pack.requiredFields).flat())])),
    // VIP comes from the account, and low confidence has its own field.
    escalation: z.array(z.enum(["security", "legal", "outage", "human_requested", "threat_of_harm"])),
    confidence: z.enum(["high", "low"]),
    summary: z.string(),
  });
  return createJson(client, "triage", schema, {
    maxTokens: 8000, system: triagePrompt(pack), user: conversation(ticket),
  }, ticket);
}
