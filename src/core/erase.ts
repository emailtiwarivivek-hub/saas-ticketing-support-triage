import { and, arrayOverlaps, count, eq, inArray, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import { getOrg } from "../auth/orgs";
import { disconnect, listConnections } from "../connectors/connections";
import { hash } from "../connectors/form/submit";
import { member, organization, user } from "../db/auth-schema";
import { systemDb } from "../db/client";
import { addLookup } from "../db/org-lookup";
import {
  accessRequests, actionProposals, approvals, attachments, contacts, drafts, employees, formSubmissions, handoffBriefs, inboundEmails, issueLinks, issues, messages, resolutions, ticketOrders, tickets, triageResults,
} from "../db/schema";
import { withTenant, type Tx } from "../db/tenant";
import { rerouteAfterChanges } from "./access";
import { audit, type Actor } from "./audit";
import { ConflictError, NotFoundError } from "./errors";
import { forgetLink } from "./resolution";

/** What erasing a customer does to each table. A test fails if a table is missing here. */
export const ERASE_RULES: Record<string, string> = {
  contacts: "name and address replaced", tickets: "subject replaced, reply address changed", messages: "text removed", attachments: "deleted",
  drafts: "text removed", handoff_briefs: "deleted, and quotes from the customer's tickets removed elsewhere", triage_results: "summary removed",
  action_proposals: "text removed", inbound_emails: "deleted if it names the address", form_submissions: "deleted",
  resolutions: "kept: states and times only", issue_links: "kept: IDs only", agent_runs: "kept: token counts only", audit_events: "kept: IDs only",
  issues: "kept: listed for removal in the issue tracker", accounts: "kept: companies, not people",
  webhook_events: "kept: IDs only", ticket_counters: "no customer data", knowledge_docs: "no customer data", knowledge_chunks: "no customer data",
  connections: "no customer data", autonomy_settings: "no customer data", data_settings: "no customer data", pack_settings: "no customer data",
  employees: "name and address replaced, and marked as left", systems: "no customer data", confirmations: "kept: IDs only",
  access_requests: "reason and note removed, and ended if still open", approvals: "comment removed",
  budgets: "no customer data", draft_reviews: "kept: IDs only", ticket_orders: "deleted", refund_limits: "no customer data", return_policies: "no customer data", spend_reservations: "kept: IDs and amounts only, for minutes",
};

export type EraseReport = {
  tickets: number;
  /** Written by the agent from the customer's words, and stored in the issue tracker too. */
  issues: { key: string; url: string }[];
  /** Other tickets whose text names the address, for example in a forwarded email. A person must decide about these. */
  mentionedIn: number[];
};

export async function findContact(tx: Tx, orgId: string, email: string) {
  const [row] = await tx.select({ id: contacts.id, name: contacts.name, email: contacts.email, tickets: count(tickets.id) }).from(contacts)
    .leftJoin(tickets, and(eq(tickets.orgId, contacts.orgId), eq(tickets.contactId, contacts.id), isNull(tickets.erasedAt)))
    .where(and(eq(contacts.orgId, orgId), eq(contacts.email, email.trim().toLowerCase()))).groupBy(contacts.id);
  return row ?? null;
}

export async function eraseContact(orgId: string, contactId: string, actor: Actor): Promise<EraseReport> {
  return withTenant(orgId, async (tx) => {
    // Locked, so an email from this person that arrives now waits, and then starts a new contact.
    const [contact] = await tx.select().from(contacts).where(and(eq(contacts.orgId, orgId), eq(contacts.id, contactId))).for("update");
    if (!contact) throw new NotFoundError("Customer");
    const own = (await tx.select({ id: tickets.id }).from(tickets)
      .where(and(eq(tickets.orgId, orgId), eq(tickets.contactId, contactId), isNull(tickets.erasedAt)))).map((t) => t.id);
    const linked = own.length ? await tx.selectDistinct({ key: issues.key, url: issues.url }).from(issues)
      .innerJoin(issueLinks, and(eq(issueLinks.orgId, issues.orgId), eq(issueLinks.issueId, issues.id)))
      .where(and(eq(issues.orgId, orgId), inArray(issueLinks.ticketId, own))) : [];
    await eraseTickets(tx, orgId, own);
    // What they wrote in someone else's ticket.
    const elsewhere = (await tx.select({ id: messages.id }).from(messages)
      .where(and(eq(messages.orgId, orgId), eq(messages.contactId, contactId), ne(messages.bodyText, "")))).map((m) => m.id);
    await eraseMessages(tx, orgId, elsewhere);
    await tx.update(contacts).set({ email: `erased-${contactId}`, name: "Erased", accountId: null })
      .where(and(eq(contacts.orgId, orgId), eq(contacts.id, contactId)));

    const left = { email: sql`'erased-' || ${employees.id}`, name: "Erased", department: "", active: false };
    const wasEmployee = await tx.update(employees).set(left).where(and(eq(employees.orgId, orgId), eq(employees.email, contact.email))).returning({ id: employees.id });
    if (wasEmployee.length) await rerouteAfterChanges(tx, orgId, new Date());

    const names = (column: unknown) => sql`position(${contact.email} in lower(${column}::text)) > 0`;
    // Emails that could not be read, or were not read yet.
    await tx.delete(inboundEmails).where(and(eq(inboundEmails.orgId, orgId), names(inboundEmails.payload)));
    await tx.delete(formSubmissions).where(and(eq(formSubmissions.orgId, orgId), eq(formSubmissions.emailHash, hash(contact.email))));
    const mentions = await tx.selectDistinct({ number: tickets.number }).from(tickets)
      .innerJoin(messages, and(eq(messages.orgId, tickets.orgId), eq(messages.ticketId, tickets.id)))
      .where(and(eq(tickets.orgId, orgId), isNull(tickets.erasedAt), or(names(messages.bodyText), names(tickets.subject)))).orderBy(tickets.number);
    await audit(tx, orgId, null, actor, "contact.erased", { contactId, tickets: own.length });
    return { tickets: own.length, issues: linked, mentionedIn: mentions.map((m) => m.number) };
  });
}

/** Removes the text of whole tickets. Numbers, dates and states stay, so past results do not change. */
export async function eraseTickets(tx: Tx, orgId: string, ids: string[]): Promise<void> {
  if (!ids.length) return;
  // Locked first, so the agent and teammates cannot add text to them meanwhile.
  await tx.select({ id: tickets.id }).from(tickets).where(and(eq(tickets.orgId, orgId), inArray(tickets.id, ids))).orderBy(tickets.id).for("update");
  const now = new Date();
  await tx.update(tickets).set({
    subject: "Erased", status: "solved", aiState: null, erasedAt: now, pausedAt: now, updatedAt: now,
    // Replies to old emails must not find this ticket.
    replyToken: sql`replace(gen_random_uuid()::text, '-', '')`,
  }).where(and(eq(tickets.orgId, orgId), inArray(tickets.id, ids)));
  const all = await tx.select({ id: messages.id }).from(messages).where(and(eq(messages.orgId, orgId), inArray(messages.ticketId, ids)));
  await eraseMessages(tx, orgId, all.map((m) => m.id));
  const inTickets = and(eq(actionProposals.orgId, orgId), inArray(actionProposals.ticketId, ids));
  await tx.update(actionProposals).set({ status: "rejected" }).where(and(inTickets, notInArray(actionProposals.status, ["done", "running"])));
  await tx.update(actionProposals).set({ params: {}, reason: "", candidates: [], result: null }).where(inTickets);
  await tx.delete(ticketOrders).where(and(eq(ticketOrders.orgId, orgId), inArray(ticketOrders.ticketId, ids)));
  const requests = await tx.update(accessRequests).set({
    reason: "", note: null, state: sql`case when ${accessRequests.state} in ('unconfirmed', 'awaiting_approval', 'approved') then 'expired' else ${accessRequests.state} end` })
    .where(and(eq(accessRequests.orgId, orgId), inArray(accessRequests.ticketId, ids))).returning({ id: accessRequests.id });
  if (requests.length) await tx.update(approvals).set({ comment: null }).where(and(eq(approvals.orgId, orgId), inArray(approvals.accessRequestId, requests.map((r) => r.id))));
  // Briefs on other tickets may quote these.
  await tx.update(handoffBriefs).set({ content: sql`jsonb_set(${handoffBriefs.content}, '{evidence}', coalesce(
      (select jsonb_agg(e) from jsonb_array_elements(${handoffBriefs.content}->'evidence') e where not e->>'sourceId' = any(${sql.param(ids)}::text[])), '[]'))` })
    .where(and(eq(handoffBriefs.orgId, orgId), arrayOverlaps(
      sql`array(select e->>'sourceId' from jsonb_array_elements(${handoffBriefs.content}->'evidence') e)`, sql`${sql.param(ids)}::text[]`)));
  for (const r of await tx.select({ id: resolutions.id }).from(resolutions).where(and(eq(resolutions.orgId, orgId), inArray(resolutions.ticketId, ids))))
    await forgetLink(tx, r.id);
}

async function eraseMessages(tx: Tx, orgId: string, ids: string[]): Promise<void> {
  if (!ids.length) return;
  // Not queued any more, so an empty reply is never sent.
  await tx.update(messages).set({ delivery: "none" }).where(and(eq(messages.orgId, orgId), inArray(messages.id, ids), eq(messages.delivery, "queued")));
  await tx.update(messages).set({ bodyText: "", emailMessageId: null }).where(and(eq(messages.orgId, orgId), inArray(messages.id, ids)));
  await tx.delete(attachments).where(and(eq(attachments.orgId, orgId), inArray(attachments.messageId, ids)));
  await tx.delete(handoffBriefs).where(and(eq(handoffBriefs.orgId, orgId), inArray(handoffBriefs.messageId, ids)));
  await tx.update(triageResults).set({ result: null }).where(and(eq(triageResults.orgId, orgId), inArray(triageResults.messageId, ids)));
  // Used drafts stay "used", because results count them.
  await tx.update(drafts).set({ autoSendAt: null, body: "", citations: [], checks: {}, status: sql`case when ${drafts.status} = 'used' then 'used' else 'discarded' end` })
    .where(and(eq(drafts.orgId, orgId), inArray(drafts.messageId, ids)));
}

/** Deletes an organisation, everything in it, and the accounts of members who belong to no other one. Can be run again if interrupted. */
export async function eraseOrg(orgId: string, typedName: string, userId: string): Promise<void> {
  const org = await getOrg(orgId);
  if (!org) throw new NotFoundError("Organisation");
  if (typedName.trim() !== org.name.trim()) throw new ConflictError();
  for (const c of await listConnections(orgId)) await disconnect(orgId, userId, c.id);
  await withTenant(orgId, async (tx) => {
    await tx.execute(sql`select control.erase_org()`);
    await addLookup(tx, orgId, "retired_slug", org.slug, "");
  });
  await systemDb.execute(sql`delete from pgboss.job where data->>'orgId' = ${orgId}`);
  await systemDb.transaction(async (tx) => {
    const people = (await tx.select({ id: member.userId }).from(member).where(eq(member.organizationId, orgId))).map((m) => m.id);
    await tx.delete(organization).where(eq(organization.id, orgId));
    if (people.length) await tx.delete(user).where(and(inArray(user.id, people),
      sql`not exists (select 1 from ${member} where ${member.userId} = ${user.id})`));
  });
}
