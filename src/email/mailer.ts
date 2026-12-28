import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { PostmarkMailer } from "../connectors/email/postmark-mailer";
import { env } from "../env";

export type OutgoingEmail = {
  from: string; to: string; subject: string; text: string; replyTo?: string; headers?: Record<string, string>;
};
export interface Mailer { send(m: OutgoingEmail): Promise<void> }

/** Permanent: sending the same email again cannot work. */
export class MailRejectedError extends Error { override name = "MailRejectedError"; }
/** The provider definitely did not accept the email, so sending again is safe. */
export class MailRetryableError extends Error { override name = "MailRetryableError"; }

const fileMailer: Mailer = {
  async send(m) {
    const dir = path.join(process.cwd(), ".outbox");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, `${Date.now()}-${randomUUID()}.json`), JSON.stringify(m, null, 2));
  },
};

let postmark: Mailer | undefined;
export function getMailer(): Mailer {
  if (env.EMAIL_MODE === "file") return fileMailer;
  return (postmark ??= new PostmarkMailer(env.POSTMARK_SERVER_TOKEN!));
}
