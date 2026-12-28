import { Errors, ServerClient } from "postmark";
import { env } from "../../env";
import { MailRejectedError, MailRetryableError, type Mailer, type OutgoingEmail } from "../../email/mailer";

const NEVER_CONNECTED = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"];
/** Postmark's client hides why a request failed. Without a connection nothing was sent, so that counts as "try later". */
const fetchOr503: typeof fetch = (input, init) => fetch(input, init).catch((e) => {
  if (NEVER_CONNECTED.includes(e?.cause?.code)) return new Response(null, { status: 503 });
  throw e;
});

export class PostmarkMailer implements Mailer {
  private client: Pick<ServerClient, "sendEmail">;
  constructor(token: string, client?: Pick<ServerClient, "sendEmail">) {
    const { host, protocol } = new URL(env.POSTMARK_API_URL);
    this.client = client ?? new ServerClient(token, { timeout: 30, requestHost: host, useHttps: protocol === "https:", fetch: fetchOr503 });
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
