import { addCustomerMessage, createTicket } from "../../src/core/tickets";
import { withTenant } from "../../src/db/tenant";
import { importDoc } from "../../src/knowledge/import";
import { importDocJob } from "../../src/worker/import-doc";

const body = (bodyText: string, isAutomated = false) => ({ bodyText, emailMessageId: null, isAutomated, attachments: [] });

export async function ticketFrom(text: string, o: { orgId?: string; email?: string; name?: string; subject?: string; automated?: boolean } = {}) {
  const { orgId = "org_a", email = "dana@x.com", name = "Dana Reyes", subject = "Help", automated } = o;
  const ids = await withTenant(orgId, (tx) => createTicket(tx, orgId, {
    contactEmail: email, contactName: name, subject, message: body(text, automated), now: new Date() }));
  return { orgId, ...ids };
}
export const customerSays = (ticket: { orgId: string; ticketId: string }, text: string, automated = false, email = "dana@x.com") =>
  withTenant(ticket.orgId, (tx) => addCustomerMessage(tx, ticket.orgId, ticket.ticketId, email, body(text, automated), new Date()));

export async function addArticle(text: string, orgId = "org_a", title = "help.md", audience: "public" | "internal" = "public") {
  const docId = await withTenant(orgId, (tx) => importDoc(tx, orgId, { source: "markdown", title, content: Buffer.from(text), audience }));
  await importDocJob({ orgId, docId });
}
