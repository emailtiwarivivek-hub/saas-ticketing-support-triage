import { and, asc, eq, isNotNull } from "drizzle-orm";
import { getOrg } from "../auth/orgs";
import { contacts, messages, tickets, type Delivery } from "../db/schema";
import { withTenant } from "../db/tenant";
import { MailRejectedError, MailRetryableError, type Mailer, type OutgoingEmail } from "../email/mailer";
import { env } from "../env";
import { withQuestionLink } from "../core/resolution";
import type { Jobs } from "./queue";

const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").trim();

export async function sendReply(job: Jobs["send-reply"], mailer: Mailer, lastAttempt = false): Promise<void> {
  const { orgId, messageId } = job;
  const org = await getOrg(orgId);
  if (!org) throw new Error("Organisation not found");

  // Committed before the email leaves, so a crash from here on can never cause a silent second send.
  const email = await withTenant(orgId, async (tx): Promise<OutgoingEmail | null> => {
    const thisMessage = and(eq(messages.orgId, orgId), eq(messages.id, messageId));
    const [reply] = await tx.select().from(messages).where(thisMessage).for("update");
    if (reply?.delivery === "sending") await tx.update(messages).set({ delivery: "unknown" }).where(thisMessage);
    if (reply?.delivery !== "queued") return null;

    const emailMessageId = `<${messageId}@${env.INBOUND_DOMAIN}>`;
    await tx.update(messages).set({ delivery: "sending", emailMessageId }).where(thisMessage);
    const [ticket] = await tx.select({ subject: tickets.subject, replyToken: tickets.replyToken, to: contacts.email })
      .from(tickets).innerJoin(contacts, and(eq(contacts.orgId, tickets.orgId), eq(contacts.id, tickets.contactId)))
      .where(and(eq(tickets.orgId, orgId), eq(tickets.id, reply.ticketId)));
    const received = await tx.select({ id: messages.emailMessageId }).from(messages)
      .where(and(eq(messages.orgId, orgId), eq(messages.ticketId, reply.ticketId),
        eq(messages.kind, "inbound"), isNotNull(messages.emailMessageId)))
      .orderBy(asc(messages.seq));
    const ids = received.map((m) => m.id!);
    // The first message holds the thread together; mail servers limit how long this header may be.
    const references = [...new Set([...ids.slice(0, 1), ...ids.slice(-9)])];
    const subject = oneLine(ticket.subject);
    return {
      from: `"${oneLine(org.name).replace(/["\\]/g, "")}" <${org.slug}@${env.INBOUND_DOMAIN}>`,
      to: ticket.to,
      replyTo: `${org.slug}+${ticket.replyToken}@${env.INBOUND_DOMAIN}`,
      subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`,
      text: await withQuestionLink(tx, orgId, messageId, reply.bodyText),
      headers: {
        "Message-ID": emailMessageId,
        // No person wrote it, so other automatic systems should not answer.
        ...(!reply.authorUserId && { "Auto-Submitted": "auto-replied" }),
        ...(ids.length && { "In-Reply-To": ids.at(-1)!, References: references.join(" ") }),
      },
    };
  });
  if (!email) return;

  const finish = (delivery: Delivery) => withTenant(orgId, (tx) => tx.update(messages).set({ delivery })
    .where(and(eq(messages.orgId, orgId), eq(messages.id, messageId), eq(messages.delivery, "sending"))));
  try {
    await mailer.send(email);
  } catch (e) {
    if (e instanceof MailRetryableError) {
      await finish(lastAttempt ? "failed" : "queued");
      throw e;
    }
    await finish(e instanceof MailRejectedError ? "failed" : "unknown");
    console.error("reply not confirmed as sent", { messageId, error: e instanceof Error ? e.name : "unknown" });
    return;
  }
  await finish("sent");
}
