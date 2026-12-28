import { listAdminEmails } from "../auth/orgs";
import { listConnections } from "../connectors/connections";
import { serviceFor } from "../connectors/services";
import type { Mailer } from "../email/mailer";
import { env } from "../env";
import type { Jobs } from "./queue";

export async function alertConnection({ orgId, connectionId }: Jobs["connection-alert"], mailer: Mailer): Promise<void> {
  const connection = (await listConnections(orgId)).find((c) => c.id === connectionId);
  if (connection?.status !== "needs_attention") return;
  const { label, lost } = serviceFor(connection.provider);
  // One email to everyone, so a retry cannot reach some people twice.
  await mailer.send({
    from: env.SYSTEM_EMAIL_FROM, to: (await listAdminEmails(orgId)).join(", "), subject: `${label} needs to be connected again`,
    text: `${label} no longer accepts our access to ${connection.settings.workspace}.\n\n${lost} until an admin connects it again:\n${new URL("/settings/connections", env.APP_URL).href}`,
  });
}
