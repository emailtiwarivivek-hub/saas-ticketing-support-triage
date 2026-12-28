import { listAdminEmails } from "../auth/orgs";
import type { Mailer } from "../email/mailer";
import { env } from "../env";
import { defaultPack } from "../packs/registry";
import type { Jobs } from "./queue";

export async function alertAutonomy({ orgId, ticketType, reason }: Jobs["autonomy-alert"], mailer: Mailer): Promise<void> {
  const to = await listAdminEmails(orgId);
  if (!to.length) return;
  const label = defaultPack.ticketTypes.find((t) => t.key === ticketType)?.label ?? ticketType;
  // One email to everyone, so a retry cannot reach some people twice.
  await mailer.send({
    from: env.SYSTEM_EMAIL_FROM, to: to.join(", "), subject: `Automatic replies are off for ${label}`,
    text: `${reason}\n\nFrom now on a person approves every AI reply to ${label} tickets. Replies that were waiting were not sent.\n\nReview the drafts:\n${new URL("/results/drafts", env.APP_URL).href}`,
  });
}
