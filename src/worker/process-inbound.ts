import { and, eq } from "drizzle-orm";
import { ZodError } from "zod";
import { parsePostmark, type InboundEmail } from "../connectors/email/parse";
import { findThread } from "../connectors/email/thread";
import { markSignedIn } from "../core/requester";
import { addCustomerMessage, createTicket } from "../core/tickets";
import { inboundEmails, messages } from "../db/schema";
import { withTenant, type Tx } from "../db/tenant";
import type { Jobs } from "./queue";

export async function processInbound(job: Jobs["process-inbound"], now: Date): Promise<void> {
  const { orgId, inboundId } = job;
  const thisEmail = and(eq(inboundEmails.orgId, orgId), eq(inboundEmails.id, inboundId));
  await withTenant(orgId, async (tx) => {
    const [row] = await tx.select().from(inboundEmails).where(thisEmail).for("update");
    if (!row || row.processedAt) return;
    let email: InboundEmail;
    try {
      email = parsePostmark(row.payload);
    } catch (e) {
      if (!(e instanceof ZodError)) throw e;
      // Retrying cannot help. Keep the raw email, and name the bad fields without quoting them.
      const fields = e.issues.map((i) => i.path.join(".")).join(", ");
      await tx.update(inboundEmails).set({ error: `Could not read: ${fields}` }).where(thisEmail);
      return;
    }
    await saveEmail(tx, orgId, email, row.signedIn, now);
    await tx.update(inboundEmails).set({ payload: null, processedAt: now, error: null }).where(thisEmail);
  });
}

async function saveEmail(tx: Tx, orgId: string, email: InboundEmail, signedIn: boolean, now: Date): Promise<void> {
  if (email.messageId) {
    // The provider can deliver one email under two of its own IDs, for example when it was sent To and Cc.
    const [known] = await tx.select({ id: messages.id }).from(messages)
      .where(and(eq(messages.orgId, orgId), eq(messages.emailMessageId, email.messageId)));
    if (known) return;
  }
  const message = {
    bodyText: email.bodyText, emailMessageId: email.messageId, isAutomated: email.isAutomated, attachments: email.attachments,
  };
  const ticketId = await findThread(tx, orgId, email);
  if (ticketId) await addCustomerMessage(tx, orgId, ticketId, email.fromEmail, message, now);
  else {
    const created = await createTicket(tx, orgId, { contactEmail: email.fromEmail, contactName: email.fromName, subject: email.subject, message, now });
    if (signedIn) await markSignedIn(tx, orgId, created.ticketId, now);
  }
}
