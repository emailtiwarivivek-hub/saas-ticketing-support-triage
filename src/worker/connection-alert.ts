import { listAdminEmails } from "../auth/orgs";
import { getConnection } from "../connectors/connections";
import type { Mailer } from "../email/mailer";
import { env } from "../env";
import type { Jobs } from "./queue";

export async function alertConnection({ orgId, connectionId }: Jobs["connection-alert"], mailer: Mailer): Promise<void> {
  const connection = await getConnection(orgId, "linear");
  if (connection?.id !== connectionId || connection.status !== "needs_attention") return;
  // One email to everyone, so a retry cannot reach some people twice.
  await mailer.send({
    from: env.SYSTEM_EMAIL_FROM, to: (await listAdminEmails(orgId)).join(", "), subject: "Linear needs to be connected again",
    text: `Linear no longer accepts our access to ${connection.settings.workspace}.\n\nTickets still work, but issues are not created or updated until an admin connects it again:\n${new URL("/settings/connections", env.APP_URL).href}`,
  });
}
