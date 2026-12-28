import { listAdminEmails } from "../auth/orgs";
import { getSpend } from "../core/budget";
import { withTenant } from "../db/tenant";
import type { Mailer } from "../email/mailer";
import { env } from "../env";
import type { Jobs } from "./queue";

export async function alertBudget({ orgId, percent }: Jobs["budget-alert"], mailer: Mailer): Promise<void> {
  const to = await listAdminEmails(orgId);
  if (!to.length) return;
  const { limitUsd } = await withTenant(orgId, (tx) => getSpend(tx, orgId));
  const reached = percent === 100;
  // One email to everyone, so a retry cannot reach some people twice.
  await mailer.send({
    from: env.SYSTEM_EMAIL_FROM, to: to.join(", "),
    subject: reached ? "The AI has reached its monthly limit" : "The AI has used 80% of its monthly limit",
    text: `${reached ? `The AI is paused, because it reached the limit of $${limitUsd} for this month. Tickets continue as usual, without drafts.`
      : `The AI has used 80% of the limit of $${limitUsd} for this month. At the limit it pauses, and tickets continue without drafts.`}\n\nAn admin can change the limit:\n${new URL("/settings/autonomy", env.APP_URL).href}`,
  });
}
