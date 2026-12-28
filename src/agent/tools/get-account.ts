import { and, desc, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { accounts, contacts, tickets } from "../../db/schema";
import { withTenant } from "../../db/tenant";
import type { AgentTool } from ".";

export const getAccount: AgentTool<Record<string, never>> = {
  name: "get_account",
  description: "Shows the company this customer belongs to, its tier, and the subjects of this customer's own recent tickets. Takes no arguments.",
  input: z.strictObject({}),
  async run({ orgId, contactId, ticketId }) {
    const text = await withTenant(orgId, async (tx) => {
      const [contact] = await tx.select({ name: accounts.name, tier: accounts.tier }).from(contacts)
        .leftJoin(accounts, and(eq(accounts.orgId, contacts.orgId), eq(accounts.id, contacts.accountId)))
        .where(and(eq(contacts.orgId, orgId), eq(contacts.id, contactId)));
      // Only this person's tickets: a colleague's may be private.
      const recent = await tx.select({ subject: tickets.subject, status: tickets.status }).from(tickets)
        .where(and(eq(tickets.orgId, orgId), eq(tickets.contactId, contactId), ne(tickets.id, ticketId)))
        .orderBy(desc(tickets.createdAt)).limit(5);
      return JSON.stringify({ company: contact?.name ?? "unknown", tier: contact?.tier ?? "standard", recentTickets: recent });
    });
    return { content: text, sources: [{ id: "account", kind: "account", label: "Customer account", text }] };
  },
};
