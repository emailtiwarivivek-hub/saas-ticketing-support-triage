import { and, eq, inArray } from "drizzle-orm";
import { getOrg, listAdminEmails } from "../auth/orgs";
import { getStore } from "../connectors/store";
import { lockProposal, setProposalStatus } from "../core/actions";
import { NotFoundError } from "../core/errors";
import { eraseContact } from "../core/erase";
import { linkToken } from "../core/links";
import { readQuestion } from "../core/shopper";
import { updateTicket } from "../core/tickets";
import { actionProposals, contacts, ticketOrders, webhookEvents } from "../db/schema";
import { withTenant } from "../db/tenant";
import type { Mailer } from "../email/mailer";
import { env } from "../env";
import { tellRefunded, type RefundOutcome } from "../packs/ecommerce/actions";
import { typeLabel } from "../packs/registry";
import { enqueue, type Jobs } from "./queue";

const HOUR = 3_600_000, CHECK_EVERY = 6 * HOUR, GIVE_UP_AFTER = 14 * 24 * HOUR;
const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ");

/** Asks the owner of an order whether they wrote to us. The address is read from the store now, and is never saved. */
export async function sendOrderMail({ orgId, id }: Jobs["order-mail"], mailer: Mailer): Promise<void> {
  const question = await withTenant(orgId, (tx) => readQuestion(tx, orgId, id)), store = await getStore(orgId), org = await getOrg(orgId);
  if (!question || question.answer || !store || !org) return;
  const order = await store.getOrder(question.externalOrderId);
  if (!order?.email) return;
  await mailer.send({ from: env.SYSTEM_EMAIL_FROM, to: order.email, subject: oneLine(`Is this you? A question about your order ${order.name}`),
    text: `Someone who writes from ${question.askedBy} asked ${org.name} about your order ${order.name}.\n\nIf this was you, open this link and confirm it. Then ${org.name} can help with the order in that conversation. If it was not you, say so there, and nothing about your order will be shared.\n\n${
      new URL(`/order/${linkToken("order", id)}`, env.APP_URL).href}\n\nThe link works for 7 days.` });
}

/** Follows a refund that Shopify had not finished. */
export async function checkRefund({ orgId, proposalId }: Jobs["check-refund"], now: Date): Promise<void> {
  const [found] = await withTenant(orgId, (tx) => tx.select().from(actionProposals).where(and(eq(actionProposals.orgId, orgId), eq(actionProposals.id, proposalId))));
  const result = found?.result as RefundOutcome | null;
  if (found?.status !== "done" || result?.status !== "pending") return;
  const store = await getStore(orgId), refund = (await store?.getOrder(result.orderId))?.refunds.find((r) => r.id === result.refundId);
  const status = refund?.status ?? "pending", tooLong = now.getTime() - (found.startedAt ?? found.createdAt).getTime() > GIVE_UP_AFTER;
  await withTenant(orgId, async (tx) => {
    const p = await lockProposal(tx, orgId, proposalId);
    if (p.status !== "done" || (p.result as RefundOutcome | null)?.status !== "pending") return;
    if (status === "succeeded") {
      await setProposalStatus(tx, p, "done", { ...result, status });
      await tellRefunded(tx, orgId, p.ticketId, result, now);
    } else if (status === "failed" || tooLong) {
      await setProposalStatus(tx, p, "failed", { problem: status === "failed" ? "Shopify could not pay this refund. The shopper was told that it is pending, so write to them." : "Shopify still says that this refund is pending after 14 days. Look at the order in Shopify." });
      await updateTicket(tx, orgId, p.ticketId, { priority: "urgent", status: "open" }, { type: "system", id: null }, now).catch((e) => { if (!(e instanceof NotFoundError)) throw e; });
    } else await enqueue(tx, "check-refund", { orgId, proposalId }, { startAfter: new Date(now.getTime() + CHECK_EVERY) });
  });
}

/** Shopify's privacy requests. The event holds IDs only: the address was looked up when it arrived. */
export async function handlePrivacy({ orgId, eventId }: Jobs["shop-privacy"], mailer: Mailer): Promise<void> {
  const [event] = await withTenant(orgId, (tx) => tx.select().from(webhookEvents).where(and(eq(webhookEvents.orgId, orgId), eq(webhookEvents.id, eventId))));
  if (!event || event.processedAt) return;
  const { topic, contactId, orders } = event.payload as { topic: string; contactId: string | null; orders: string[] };
  if (topic === "customers/data_request") {
    const [contact] = contactId ? await withTenant(orgId, (tx) => tx.select({ email: contacts.email }).from(contacts).where(and(eq(contacts.orgId, orgId), eq(contacts.id, contactId)))) : [];
    await mailer.send({ from: env.SYSTEM_EMAIL_FROM, to: (await listAdminEmails(orgId)).join(", "), subject: "A shopper asked for their data",
      text: contact ? `Shopify passed on a request from ${contact.email} for the data you hold about them. You have 30 days.\n\nDownload it here and send it to them:\n${new URL(`/api/export?contact=${contactId}`, env.APP_URL).href}`
        : "Shopify passed on a shopper’s request for the data you hold about them. Nobody with their address has written to your support desk, so there is nothing here to send." });
  } else {
    if (contactId) await eraseContact(orgId, contactId, { type: "system", id: "shopify" }).catch((e) => { if (!(e instanceof NotFoundError)) throw e; });
    await withTenant(orgId, (tx) => tx.delete(ticketOrders).where(and(eq(ticketOrders.orgId, orgId), inArray(ticketOrders.externalOrderId, orders))));
  }
  await withTenant(orgId, (tx) => tx.update(webhookEvents).set({ processedAt: new Date() }).where(and(eq(webhookEvents.orgId, orgId), eq(webhookEvents.id, eventId))));
}

export async function alertSpike({ orgId, type, tickets }: Jobs["spike-alert"], mailer: Mailer): Promise<void> {
  const label = typeLabel(type).toLowerCase();
  await mailer.send({ from: env.SYSTEM_EMAIL_FROM, to: (await listAdminEmails(orgId)).join(", "), subject: `Many more tickets than usual: ${label}`,
    text: `${tickets} tickets of the type “${label}” arrived in the last 24 hours, far more than usual. There may be one cause, such as a delivery problem.\n\n${new URL("/inbox", env.APP_URL).href}` });
}
