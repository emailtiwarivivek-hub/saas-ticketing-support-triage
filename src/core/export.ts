import { and, asc, eq, getTableColumns, gt, inArray, is, sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { listMembers } from "../auth/orgs";
import * as schema from "../db/schema";
import { withTenant } from "../db/tenant";

const TABLES = Object.values(schema).flatMap((t) => (is(t, PgTable) && getTableConfig(t).schema === "app" ? [t as PgTable] : []));
const PAGE = 200;

/** Every row of one organisation, one JSON object per line. Read in pages, so size does not matter. Access keys are left out. */
export async function* exportOrg(orgId: string): AsyncGenerator<string> {
  for (const m of await listMembers(orgId)) yield line("members", m);
  for (const table of TABLES) {
    const { name } = getTableConfig(table), { id, orgId: owner } = getTableColumns(table), key = id ?? owner;
    // Attachments can be large, so they are read one at a time.
    const size = name === "attachments" || name === "knowledge_docs" ? 1 : PAGE;
    for (let after: string | undefined, more = true; more;) {
      const rows = await withTenant(orgId, (tx) => tx.select({
        key: sql<string>`${key}::text`, row: sql<object>`to_jsonb(${sql.identifier(name)}) - 'credentials_encrypted' - 'search'`,
      }).from(table).where(sql`${owner} = ${orgId} ${after === undefined ? sql`` : sql`and ${gt(key, after)}`}`).orderBy(asc(key)).limit(size));
      for (const { row } of rows) yield line(name, row);
      after = rows.at(-1)?.key;
      more = rows.length === size;
    }
  }
}

/** What we hold about one customer, for a request from them. */
export async function* exportContact(orgId: string, contactId: string): AsyncGenerator<string> {
  const { attachments, contacts, messages, ticketOrders, tickets } = schema;
  const own = await withTenant(orgId, async (tx) => {
    for (const row of await tx.select().from(contacts).where(and(eq(contacts.orgId, orgId), eq(contacts.id, contactId)))) return { contact: row,
      tickets: await tx.select({ id: tickets.id, number: tickets.number, subject: tickets.subject, status: tickets.status, createdAt: tickets.createdAt }).from(tickets).where(and(eq(tickets.orgId, orgId), eq(tickets.contactId, contactId))).orderBy(tickets.number) };
  });
  if (!own) return;
  yield line("contacts", own.contact);
  for (const ticket of own.tickets) {
    yield line("tickets", ticket);
    const rest = await withTenant(orgId, async (tx) => {
      const thread = await tx.select({ id: messages.id, kind: messages.kind, bodyText: messages.bodyText, createdAt: messages.createdAt }).from(messages).where(and(eq(messages.orgId, orgId), eq(messages.ticketId, ticket.id))).orderBy(messages.seq);
      const files = thread.length ? await tx.select({ id: attachments.id, messageId: attachments.messageId, filename: attachments.filename }).from(attachments).where(and(eq(attachments.orgId, orgId), inArray(attachments.messageId, thread.map((m) => m.id)))) : [];
      return { thread, files, orders: await tx.select({ orderName: ticketOrders.orderName, createdAt: ticketOrders.createdAt }).from(ticketOrders).where(and(eq(ticketOrders.orgId, orgId), eq(ticketOrders.ticketId, ticket.id))) };
    });
    for (const m of rest.thread) yield line("messages", m);
    for (const f of rest.files) yield line("attachments", f);
    for (const o of rest.orders) yield line("ticket_orders", o);
  }
}

const line = (table: string, row: object) => `${JSON.stringify({ table, row })}\n`;
