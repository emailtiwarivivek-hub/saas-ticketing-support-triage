import { Errors, ServerClient } from "postmark";
import { MailRejectedError, MailRetryableError, type Mailer, type OutgoingEmail } from "../../email/mailer";

export class PostmarkMailer implements Mailer {
  private client: Pick<ServerClient, "sendEmail">;
  constructor(token: string, client?: Pick<ServerClient, "sendEmail">) {
    this.client = client ?? new ServerClient(token, { timeout: 30 });
  }

  async send(m: OutgoingEmail): Promise<void> {
    try {
      await this.client.sendEmail({
        From: m.from, To: m.to, Subject: m.subject, TextBody: m.text, ReplyTo: m.replyTo,
        Headers: Object.entries(m.headers ?? {}).map(([Name, Value]) => ({ Name, Value })),
      });
    } catch (e) {
      const status = e instanceof Errors.PostmarkError ? e.statusCode : 0;
      if (status === 429 || status === 503) throw new MailRetryableError();
      if (status === 401 || status === 404 || status === 422) throw new MailRejectedError();
      // A 500 or a timeout: Postmark may or may not have sent it.
      throw e;
    }
  }
}
