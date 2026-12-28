import { and, eq } from "drizzle-orm";
import { findOrg } from "../db/org-lookup";
import { resolutions, tickets, type ResolutionState } from "../db/schema";
import { withTenant } from "../db/tenant";
import { noteForStaff } from "./deliver";
import { latestResolution, recordResolution } from "./resolution";
import { lockTicket, updateTicket } from "./tickets";

type Question = { orgId: string; ticketId: string; resolutionId: string; subject: string; state: ResolutionState };

/** What a customer's link asks about. Null when it is unknown, expired, or about an earlier solution. Changes nothing. */
export async function findQuestion(token: string): Promise<Question | null> {
  const found = await findOrg("resolution_link", token);
  if (!found) return null;
  const { orgId, targetId: resolutionId } = found;
  return withTenant(orgId, async (tx) => {
    const [row] = await tx.select({ ticketId: tickets.id, subject: tickets.subject }).from(resolutions)
      .innerJoin(tickets, and(eq(tickets.orgId, resolutions.orgId), eq(tickets.id, resolutions.ticketId)))
      .where(and(eq(resolutions.orgId, orgId), eq(resolutions.id, resolutionId)));
    const latest = row && await latestResolution(tx, orgId, row.ticketId);
    return latest?.id === resolutionId ? { orgId, resolutionId, ...row, state: latest.state } : null;
  });
}

/** Records a customer's answer. Returns false when the question is out of date. */
export async function answerQuestion(token: string, solved: boolean, now: Date): Promise<boolean> {
  const question = await findQuestion(token);
  if (!question) return false;
  const { orgId, ticketId, resolutionId } = question;
  return withTenant(orgId, async (tx) => {
    const ticket = await lockTicket(tx, orgId, ticketId);
    const latest = await latestResolution(tx, orgId, ticketId);
    if (latest?.id !== resolutionId || latest.state === "reopened") return false;
    // Answering the same again changes nothing.
    if (solved && latest.state === "confirmed") return true;
    await noteForStaff(tx, ticket, solved ? "The customer answered: yes, this solved it." : "The customer answered: no, this did not solve it.", now);
    if (solved) await recordResolution(tx, orgId, ticketId, "customer_yes", now);
    // Reopening records the answer too.
    else if (ticket.status === "solved") await updateTicket(tx, orgId, ticketId, { status: "open" }, { type: "contact", id: ticket.contactId }, now);
    else await recordResolution(tx, orgId, ticketId, "customer_no", now);
    return true;
  });
}
