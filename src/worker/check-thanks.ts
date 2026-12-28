import { GeminiModelClient, ModelOutputError, ModelUnavailableError, type ModelClient } from "../agent/client";
import { loadTicket } from "../agent/context";
import { saysOnlyThanks } from "../agent/thanks";
import { recordResolution } from "../core/resolution";
import { lockTicket, reopenForMessage } from "../core/tickets";
import { withTenant } from "../db/tenant";
import { enqueue } from "./queue";
import type { Jobs } from "./queue";

const gemini = new GeminiModelClient();

/** Keeps the ticket solved only when the message is certainly just thanks. */
export async function checkThanks(job: Jobs["check-thanks"], model: ModelClient = gemini): Promise<void> {
  const { orgId, ticketId, messageId } = job;
  const isLatest = (t: Awaited<ReturnType<typeof loadTicket>>) =>
    t?.status === "solved" && t.messages.findLast((m) => m.kind === "inbound" && !m.isAutomated)?.id === messageId;
  const ticket = await withTenant(orgId, (tx) => loadTicket(tx, orgId, ticketId));
  if (!ticket || !isLatest(ticket)) return;
  const onlyThanks = await saysOnlyThanks(model, ticket).catch((e) => {
    if (e instanceof ModelUnavailableError || e instanceof ModelOutputError) return false;
    throw e;
  });
  await withTenant(orgId, async (tx) => {
    const { source } = await lockTicket(tx, orgId, ticketId);
    // Someone wrote or reopened it meanwhile, and that already started what is needed.
    if (!isLatest(await loadTicket(tx, orgId, ticketId))) return;
    if (onlyThanks) {
      await recordResolution(tx, orgId, ticketId, "customer_message", new Date());
      // Zendesk reopened its ticket when the message arrived.
      if (source !== "native") await enqueue(tx, "write-back", { orgId, ticketId });
    } else await reopenForMessage(tx, orgId, ticketId, messageId, new Date());
  });
}
