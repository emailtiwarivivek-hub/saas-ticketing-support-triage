import { listAdminEmails } from "../auth/orgs";
import { listConnections } from "../connectors/connections";
import { serviceFor } from "../connectors/services";
import type { Mailer } from "../email/mailer";
import { env } from "../env";
import type { Jobs } from "./queue";

export async function alertConnection({ orgId, connectionId, webhook }: Jobs["connection-alert"], mailer: Mailer): Promise<void> {
  const connection = (await listConnections(orgId)).find((c) => c.id === connectionId);
  if (!connection || connection.status !== (webhook ? "active" : "needs_attention")) return;
  const { label, lost } = serviceFor(connection.provider);
  if (webhook) return mailer.send({
    from: env.SYSTEM_EMAIL_FROM, to: (await listAdminEmails(orgId)).join(", "), subject: `${label} no longer tells us about changes at once`,
    text: `We could not renew our webhook in ${connection.settings.workspace}. Changes are now found only once a day. Connecting again usually helps:\n${new URL("/settings/connections", env.APP_URL).href}`,
  });
  // One email to everyone, so a retry cannot reach some people twice.
  await mailer.send({
    from: env.SYSTEM_EMAIL_FROM, to: (await listAdminEmails(orgId)).join(", "), subject: `${label} needs to be connected again`,
    text: `${label} no longer accepts our access to ${connection.settings.workspace}.\n\n${lost} until an admin connects it again:\n${new URL("/settings/connections", env.APP_URL).href}`,
  });
}
