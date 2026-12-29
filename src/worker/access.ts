import { eq, and } from "drizzle-orm";
import { listAdminEmails } from "../auth/orgs";
import { accessFor, checkAccess, makeCode, viewApproval } from "../core/access";
import { linkToken } from "../core/links";
import { organization } from "../db/auth-schema";
import { systemDb } from "../db/client";
import { accessRequests, tickets } from "../db/schema";
import { withTenant } from "../db/tenant";
import type { Mailer } from "../email/mailer";
import { env } from "../env";
import type { Jobs } from "./queue";

/** Emails about access requests to people who are not part of the ticket: approvers and IT. */
export async function sendAccessMail({ orgId, kind, id }: Jobs["access-mail"], mailer: Mailer, now: Date): Promise<void> {
  const send = (to: string, subject: string, text: string) => mailer.send({ from: env.SYSTEM_EMAIL_FROM, to, subject, text });
  if (kind === "it") {
    const found = await withTenant(orgId, async (tx) => {
      const [t] = await tx.select({ id: tickets.id, number: tickets.number }).from(accessRequests)
        .innerJoin(tickets, and(eq(tickets.orgId, accessRequests.orgId), eq(tickets.id, accessRequests.ticketId))).where(and(eq(accessRequests.orgId, orgId), eq(accessRequests.id, id)));
      return t && { number: t.number, access: await accessFor(tx, orgId, t.id) };
    });
    if (found?.access?.state !== "awaiting_approval") return;
    // One email to everyone, so a retry cannot reach some people twice.
    return send((await listAdminEmails(orgId)).join(", "), `Access request #${found.number} needs your attention`,
      `${found.access.problem ?? "It has waited two days for approval."}\n\n${new URL(`/tickets/${found.number}`, env.APP_URL).href}`);
  }
  const work = await withTenant(orgId, async (tx) => {
    const view = await viewApproval(tx, orgId, id);
    return view?.open ? { view, code: kind === "code" ? await makeCode(tx, orgId, id, now) : null } : null;
  });
  if (!work) return;
  const { view, code } = work;
  if (code) return send(view.approverEmail, "Your code to decide about an access request",
    `${code}\n\nThis code works for 10 minutes. Enter it on the page of the access request. If you did not ask for it, someone else has your link: do not pass the code on.`);
  await send(view.approverEmail, `${kind === "remind" ? "Reminder: " : ""}${view.employee.name.replace(/[\r\n]+/g, " ")} asks for access`,
    `${view.employee.name} (${view.employee.email}) asks for this access, and needs your approval:\n\n${view.details}\n\nApprove or refuse it here:\n${
      new URL(`/approve/${linkToken("approve", id)}`, env.APP_URL).href}\n\nWe send a code to this address before you can decide, so a forwarded link is not enough.`);
}

export async function checkAllAccess(now: Date): Promise<void> {
  // shortcut: visits every organisation, keep a list of those with open requests when there are thousands.
  for (const { id } of await systemDb.select({ id: organization.id }).from(organization))
    await withTenant(id, (tx) => checkAccess(tx, id, now)).catch((e) => console.error("access check failed", { orgId: id, error: e instanceof Error ? e.name : "unknown" }));
}
