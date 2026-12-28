import { eq } from "drizzle-orm";
import { Errors } from "postmark";
import { PostmarkMailer } from "../../src/connectors/email/postmark-mailer";
import { ConflictError } from "../../src/core/errors";
import { addCustomerMessage, createTicket, replyToTicket, retryDelivery } from "../../src/core/tickets";
import { organization } from "../../src/db/auth-schema";
import { systemDb } from "../../src/db/client";
import { messages, tickets, type Delivery } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { MailRejectedError, MailRetryableError, type OutgoingEmail } from "../../src/email/mailer";
import { sendReply } from "../../src/worker/send-reply";
import { queuedJobs, resetDb } from "../helpers/db";

const orgId = "org_acme", now = new Date("2027-01-04T09:00:00Z");
beforeEach(async () => {
  await resetDb();
  await systemDb.insert(organization).values({ id: orgId, slug: "acme", name: 'Acme "Ltd"', createdAt: now });
});

const inbound = (emailMessageId: string) => ({ bodyText: "b", emailMessageId, isAutomated: false, attachments: [] });
async function setup(subject = "Export fails") {
  const { ticketId, messageId } = await withTenant(orgId, (tx) => createTicket(tx, orgId, {
    contactEmail: "dana@x.com", contactName: "Dana", subject, message: inbound("<new-1@x.com>"), now }));
  return { ticketId, job: { orgId, messageId: await reply(ticketId, messageId) } };
}
const reply = (ticketId: string, lastSeenMessageId: string) => withTenant(orgId, (tx) =>
  replyToTicket(tx, orgId, { ticketId, userId: "u", bodyText: "Try this", lastSeenMessageId, now }));
const read = (id: string) => withTenant(orgId, async (tx) => (await tx.select().from(messages).where(eq(messages.id, id)))[0]);
const set = (id: string, delivery: Delivery) =>
  withTenant(orgId, (tx) => tx.update(messages).set({ delivery }).where(eq(messages.id, id)));
function mailer(error?: Error) {
  const sent: OutgoingEmail[] = [];
  return { sent, send: async (m: OutgoingEmail) => { sent.push(m); if (error) throw error; } };
}

test("accepted: sent, and running the job again sends nothing", async () => {
  const { job } = await setup();
  const m = mailer();
  await sendReply(job, m);
  await sendReply(job, m);
  expect(m.sent).toHaveLength(1);
  expect((await read(job.messageId)).delivery).toBe("sent");
});

test("rejected: failed, without a retry", async () => {
  const { job } = await setup();
  await sendReply(job, mailer(new MailRejectedError()));
  expect((await read(job.messageId)).delivery).toBe("failed");
});

test("not accepted yet: queued again and the job retries; retries exhausted sets failed", async () => {
  const { job } = await setup();
  await expect(sendReply(job, mailer(new MailRetryableError()))).rejects.toThrow(MailRetryableError);
  expect((await read(job.messageId)).delivery).toBe("queued");
  await expect(sendReply(job, mailer(new MailRetryableError()), true)).rejects.toThrow(MailRetryableError);
  expect((await read(job.messageId)).delivery).toBe("failed");
});

test("timeout: unknown, without a retry", async () => {
  const { job } = await setup();
  await sendReply(job, mailer(new Error("timeout")));
  expect((await read(job.messageId)).delivery).toBe("unknown");
});

test("running the job again after a crash mid-send never calls the mailer", async () => {
  const { job } = await setup();
  await set(job.messageId, "sending");
  const m = mailer();
  await sendReply(job, m);
  expect(m.sent).toEqual([]);
  expect((await read(job.messageId)).delivery).toBe("unknown");
});

test("the email carries the reply-token address, our Message-ID, In-Reply-To and References", async () => {
  const { job, ticketId } = await setup();
  const m = mailer();
  await sendReply(job, m);
  const [ticket] = await withTenant(orgId, (tx) => tx.select().from(tickets).where(eq(tickets.id, ticketId)));
  const id = `<${job.messageId}@inbound.localhost>`;
  expect(m.sent[0]).toEqual({
    from: '"Acme Ltd" <acme@inbound.localhost>', to: "dana@x.com", subject: "Re: Export fails", text: "Try this",
    replyTo: `acme+${ticket.replyToken}@inbound.localhost`,
    headers: { "Message-ID": id, "In-Reply-To": "<new-1@x.com>", References: "<new-1@x.com>" },
  });
  expect((await read(job.messageId)).emailMessageId).toBe(id);
});

test("line breaks in a subject cannot add headers, and Re: is not doubled", async () => {
  const { job } = await setup("RE: hello\r\nBcc: eve@evil.com");
  const m = mailer();
  await sendReply(job, m);
  expect(m.sent[0].subject).toBe("RE: hello Bcc: eve@evil.com");
});

test("two replies on one ticket both reference the customer's original message", async () => {
  const { job, ticketId } = await setup();
  const m = mailer();
  await sendReply(job, m);
  const second = await withTenant(orgId, (tx) => addCustomerMessage(tx, orgId, ticketId, "dana@x.com", inbound("<more@x.com>"), now));
  await sendReply({ orgId, messageId: await reply(ticketId, second) }, m);
  expect(m.sent.map((s) => s.headers?.References)).toEqual(["<new-1@x.com>", "<new-1@x.com> <more@x.com>"]);
  expect(m.sent[1].headers?.["In-Reply-To"]).toBe("<more@x.com>");
});

test("retryDelivery is allowed from failed or unknown only", async () => {
  const { job } = await setup();
  const retry = () => withTenant(orgId, (tx) => retryDelivery(tx, orgId, job.messageId, "u"));
  for (const from of ["queued", "sending", "sent"] as const) {
    await set(job.messageId, from);
    await expect(retry()).rejects.toThrow(ConflictError);
  }
  for (const from of ["failed", "unknown"] as const) {
    await set(job.messageId, from);
    await retry();
    expect((await read(job.messageId)).delivery).toBe("queued");
  }
  expect(await queuedJobs("send-reply")).toHaveLength(3);
});

test("Postmark errors map to rejected, retryable or uncertain", async () => {
  const send = (status: number) => new PostmarkMailer("t", {
    sendEmail: () => Promise.reject(new Errors.PostmarkError("x", 0, status)) as never,
  }).send({ from: "a", to: "b", subject: "s", text: "t" });
  for (const s of [429, 503]) await expect(send(s)).rejects.toThrow(MailRetryableError);
  for (const s of [401, 422]) await expect(send(s)).rejects.toThrow(MailRejectedError);
  for (const s of [500, 0]) await expect(send(s)).rejects.toThrow(Errors.PostmarkError);
  // Nothing listens at the test address, so nothing was sent.
  await expect(new PostmarkMailer("t").send({ from: "a", to: "b", subject: "s", text: "t" })).rejects.toThrow(MailRetryableError);
});
