import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { runAgent } from "../../src/agent/pipeline";
import { agentVersion } from "../../src/agent/version";
import { DEFAULT_PACK } from "../../src/packs/registry";
import { contacts, draftReviews, drafts, messages, ticketCounters, tickets } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import type { Triage } from "../../src/packs/types";
import { calls, FakeModelClient, json, text, triaged } from "./model";
import { addArticle, ticketFrom } from "./tickets";

export const AGENT_VERSION = agentVersion(DEFAULT_PACK);

/** Gives a ticket type `count` good reviews of drafts on solved tickets. */
export async function earn(orgId: string, count: number, ticketType = "how_to") {
  await withTenant(orgId, async (tx) => {
    const now = new Date();
    const [contact] = await tx.insert(contacts).values({ orgId, email: `${randomUUID()}@earlier.com`, name: "Earlier" }).returning();
    const [{ last }] = await tx.insert(ticketCounters).values({ orgId, lastNumber: count })
      .onConflictDoUpdate({ target: ticketCounters.orgId, set: { lastNumber: sql`${ticketCounters.lastNumber} + ${count}` } }).returning({ last: ticketCounters.lastNumber });
    const old = await tx.insert(tickets).values(Array.from({ length: count }, (_, i) => ({
      orgId, number: last - i, subject: "Earlier", status: "solved" as const, priority: "normal" as const, contactId: contact.id, type: ticketType,
      replyToken: randomUUID(), firstResponseDueAt: now, resolutionDueAt: now, solvedAt: now, pausedAt: now }))).returning({ id: tickets.id });
    const made = await tx.insert(messages).values(old.map((t) => ({ orgId, ticketId: t.id, kind: "inbound" as const, contactId: contact.id, bodyText: "Earlier question" })))
      .returning({ ticketId: messages.ticketId, messageId: messages.id });
    const rows = await tx.insert(drafts).values(made.map(({ ticketId, messageId }) => ({
      orgId, ticketId, messageId, body: "b", citations: [], checks: { pass: true, claims: [] }, status: "used" as const, ticketType, agentVersion: AGENT_VERSION,
    }))).returning({ id: drafts.id });
    await tx.insert(draftReviews).values(rows.map((r) => ({ orgId, draftId: r.id, reviewerId: "u1", outcome: "unchanged" as const })));
  });
}

/** A new ticket whose draft passed the check and cites an article. */
export async function readyDraft(o: { triage?: Partial<Triage>; orgId?: string; question?: string } = {}) {
  const { orgId = "org_a" } = o;
  await addArticle("# Limits\nExports stop at 50,000 rows.", orgId);
  const job = await ticketFrom(o.question ?? "Why does my export stop?", { orgId });
  await runAgent(job, new FakeModelClient([
    json(triaged(o.triage)), calls(["search_knowledge", { query: "export" }]),
    ({ contents }) => {
      const [found] = contents.at(-1)!.parts![0].functionResponse!.response!.result as { passages: { id: string }[] }[];
      return text(`Exports stop at 50,000 rows. [[${found.passages[0].id}]]`);
    },
    json({ claims: [{ text: "Exports stop at 50,000 rows.", supported: true, reason: "r" }] })]));
  const [draft] = await withTenant(orgId, (tx) => tx.select().from(drafts).where(eq(drafts.messageId, job.messageId)));
  return { ...job, draftId: draft.id, draft };
}
