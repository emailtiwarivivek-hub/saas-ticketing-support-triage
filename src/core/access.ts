import { createHash, createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { and, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { listMembers } from "../auth/orgs";
import type { Member } from "../auth/session";
import { addLookup, findOrg, takeLookup } from "../db/org-lookup";
import { accessRequests, approvals, employees, systems, tickets, type AccessState, type ApproverRole } from "../db/schema";
import { withTenant, type Tx } from "../db/tenant";
import { env } from "../env";
import { enqueue } from "../worker/queue";
import { audit, type Actor } from "./audit";
import { findEmployee, type Employee, type System } from "./directory";
import { ConflictError, NotFoundError } from "./errors";
import { QUESTION } from "./fix-message";
import { linkToken } from "./links";
import { askRequester, requesterOf, sendNotice } from "./requester";
import { insertTicket, lockTicket, updateTicket } from "./tickets";

const HOUR = 3_600_000, DAY = 24 * HOUR;
const REMIND_AFTER = DAY, TELL_IT_AFTER = 2 * DAY, EXPIRES_AFTER = 7 * DAY;
const CODE_LASTS = 10 * 60_000, CODE_ATTEMPTS = 5, MAX_CODES = 10, CODE_PAUSE = 60_000;

type Request = typeof accessRequests.$inferSelect;
type Approval = typeof approvals.$inferSelect;
type Details = { systemId: string; level: string; reason: string; expiresOn: string | null };
const system = { type: "system" as const, id: null };

/** The request cannot be made like this. The message is safe to show. */
export class AccessError extends Error { override name = "AccessError"; }

const hashOf = (employeeId: string, d: Omit<Details, "reason">) =>
  createHash("sha256").update(JSON.stringify([employeeId, d.systemId, d.level, d.expiresOn])).digest("hex");
const day = (d: Date) => d.toISOString().slice(0, 10);
const byId = (orgId: string, id: string) => and(eq(accessRequests.orgId, orgId), eq(accessRequests.id, id));
const facts = (r: Pick<Request, "id" | "systemId" | "level" | "expiresOn" | "paramsHash" | "employeeId">) =>
  ({ requestId: r.id, employeeId: r.employeeId, systemId: r.systemId, level: r.level, expiresOn: r.expiresOn, paramsHash: r.paramsHash });

const lines = (r: Pick<Request, "level" | "reason" | "expiresOn">, systemName: string) =>
  `System: ${systemName}\nAccess: ${r.level}\nReason: ${r.reason}\nUntil: ${r.expiresOn ?? "no end date"}`;

async function requestOf(tx: Tx, orgId: string, ticketId: string): Promise<Request | null> {
  const [row] = await tx.select().from(accessRequests).where(and(eq(accessRequests.orgId, orgId), eq(accessRequests.ticketId, ticketId)));
  return row ?? null;
}
async function getSystem(tx: Tx, orgId: string, id: string): Promise<System> {
  const [row] = await tx.select().from(systems).where(and(eq(systems.orgId, orgId), eq(systems.id, id)));
  if (!row) throw new NotFoundError("System");
  return row;
}
async function getEmployee(tx: Tx, orgId: string, id: string | null): Promise<Employee | null> {
  if (!id) return null;
  const [row] = await tx.select().from(employees).where(and(eq(employees.orgId, orgId), eq(employees.id, id)));
  return row ?? null;
}

/**
 * Records which access a ticket asks for, and asks the employee to confirm exactly that. Asking for something else voids every confirmation and approval.
 * Returns false when nothing changed.
 */
export async function requestAccess(tx: Tx, orgId: string, ticketId: string, messageId: string | null, details: Details, actor: Actor, now: Date): Promise<boolean> {
  const ticket = await lockTicket(tx, orgId, ticketId);
  const { employee } = await requesterOf(tx, orgId, ticketId);
  if (!employee?.active) throw new AccessError("The sender is not an active employee in the directory.");
  const { systemId, level, expiresOn } = details, reason = details.reason.trim().slice(0, 1000);
  const wanted = await getSystem(tx, orgId, systemId);
  if (!wanted.accessLevels.includes(level)) throw new AccessError(`${wanted.name} has no such access level.`);
  if (!reason) throw new AccessError("Give the reason for this access.");
  if (expiresOn && expiresOn <= day(now)) throw new AccessError("The end date must be in the future.");
  const paramsHash = hashOf(employee.id, { systemId, level, expiresOn }), before = await requestOf(tx, orgId, ticketId);
  if (before?.state === "provisioned") throw new AccessError("The access from this ticket is already set up. Use a new ticket for a change.");
  // The agent must not start a finished request again. A teammate may.
  const finished = before?.state === "denied" || before?.state === "expired";
  if (before?.paramsHash === paramsHash && !(finished && actor.type === "user")) return false;

  const values = { employeeId: employee.id, systemId, level, reason, expiresOn, paramsHash, messageId, state: "unconfirmed" as const, problem: null,
    stateSince: now, remindedAt: null, itToldAt: null };
  if (before) await dropApprovals(tx, orgId, before.id);
  const [saved] = await tx.insert(accessRequests).values({ orgId, ticketId, ...values })
    .onConflictDoUpdate({ target: [accessRequests.orgId, accessRequests.ticketId], set: values }).returning();
  await audit(tx, orgId, ticketId, actor, before ? "access.changed" : "access.requested", facts(saved));
  if (!await askRequester(tx, orgId, ticketId, now, { paramsHash, text: lines(saved, wanted.name) }))
    await tx.update(accessRequests).set({ problem: "This employee was asked to confirm too many requests within an hour. Speak to them first." }).where(byId(orgId, saved.id));
  if (ticket.status === "solved") await updateTicket(tx, orgId, ticketId, { status: "open" }, actor, now);
  return true;
}

/** What the employee confirms, or null when the request is a different one by now. */
export async function describeAccess(tx: Tx, orgId: string, ticketId: string, paramsHash: string): Promise<string | null> {
  const r = await requestOf(tx, orgId, ticketId);
  return r?.paramsHash === paramsHash && r.state === "unconfirmed" ? lines(r, (await getSystem(tx, orgId, r.systemId)).name) : null;
}

/** Who must approve. Always from the directory, never from what the request says. `routeToIt` says why IT must choose someone. */
export function requiredApprovers(
  employee: Pick<Employee, "id" | "managerId">, wanted: Pick<System, "sensitivity" | "ownerEmployeeId">, find: (id: string) => Pick<Employee, "id" | "active"> | undefined,
): { approvers: { employeeId: string; role: ApproverRole }[]; routeToIt: string | null } {
  const approvers: { employeeId: string; role: ApproverRole }[] = [], problems: string[] = [];
  const add = (role: ApproverRole, id: string | null, label: string) => {
    const person = id ? find(id) : undefined;
    if (!person) problems.push(`The directory names no ${label}.`);
    else if (!person.active) problems.push(`The ${label} has left.`);
    else if (person.id === employee.id) problems.push(`The employee is the ${label}, and cannot approve their own request.`);
    else if (approvers.some((a) => a.employeeId === person.id)) problems.push(`The manager is also the ${label}, and one person cannot approve twice.`);
    else approvers.push({ employeeId: person.id, role });
  };
  add("manager", employee.managerId, "manager");
  if (wanted.sensitivity === "sensitive") add("system_owner", wanted.ownerEmployeeId, "system owner");
  return { approvers, routeToIt: problems.length ? `${problems.join(" ")} Choose who approves instead.` : null };
}
const rolesFor = (s: Pick<System, "sensitivity">): ApproverRole[] => s.sensitivity === "sensitive" ? ["manager", "system_owner"] : ["manager"];

/** The employee confirmed this request. The caller holds the ticket's lock. */
export async function confirmAccess(tx: Tx, orgId: string, ticketId: string, paramsHash: string, now: Date): Promise<void> {
  const r = await requestOf(tx, orgId, ticketId);
  if (r?.state !== "unconfirmed" || r.paramsHash !== paramsHash) throw new ConflictError();
  const wanted = await getSystem(tx, orgId, r.systemId), employee = (await getEmployee(tx, orgId, r.employeeId))!;
  const people = new Map((await tx.select().from(employees).where(and(eq(employees.orgId, orgId),
    inArray(employees.id, [employee.managerId, wanted.ownerEmployeeId].filter((id) => id !== null))))).map((e) => [e.id, e]));
  const { approvers, routeToIt } = requiredApprovers(employee, wanted, (id) => people.get(id));
  await tx.update(accessRequests).set({ state: "awaiting_approval", stateSince: now, problem: routeToIt }).where(byId(orgId, r.id));
  for (const a of approvers) await askApprover(tx, orgId, r, a.employeeId, a.role, now);
  if (routeToIt) await enqueue(tx, "access-mail", { orgId, kind: "it", id: r.id });
}

/** The employee did not ask for this. */
export async function refuseAccess(tx: Tx, orgId: string, ticketId: string, now: Date): Promise<void> {
  const r = await requestOf(tx, orgId, ticketId);
  if (!r || r.state === "provisioned") return;
  await dropApprovals(tx, orgId, r.id);
  await setState(tx, orgId, r, "denied", now, { type: "contact", id: null }, { problem: "The employee says that they did not ask for this." });
}

async function askApprover(tx: Tx, orgId: string, r: Request, approverId: string, role: ApproverRole, now: Date): Promise<void> {
  const [{ id }] = await tx.insert(approvals).values({ orgId, accessRequestId: r.id, approverId, role, paramsHash: r.paramsHash }).returning({ id: approvals.id });
  await addLookup(tx, orgId, "approval_link", linkToken("approve", id), id, new Date(now.getTime() + EXPIRES_AFTER));
  await enqueue(tx, "access-mail", { orgId, kind: "approve", id });
  await audit(tx, orgId, r.ticketId, system, "access.approver_asked", { ...facts(r), approverId, role });
}

async function dropApprovals(tx: Tx, orgId: string, requestId: string, ids?: string[]): Promise<void> {
  const gone = await tx.delete(approvals).where(and(eq(approvals.orgId, orgId), eq(approvals.accessRequestId, requestId), ids && inArray(approvals.id, ids))).returning({ id: approvals.id });
  for (const a of gone) await takeLookup(tx, "approval_link", linkToken("approve", a.id));
}

async function setState(tx: Tx, orgId: string, r: Request, state: AccessState, now: Date, actor: Actor, extra: Partial<Request> = {}, data: object = {}): Promise<void> {
  await tx.update(accessRequests).set({ state, stateSince: now, ...extra }).where(byId(orgId, r.id));
  await audit(tx, orgId, r.ticketId, actor, `access.${state}`, { ...facts(r), ...data });
}

/** IT names someone where the directory could not. Never the employee, someone who has left, or a person who approves already. */
export async function assignApprover(tx: Tx, orgId: string, requestId: string, email: string, member: Member, now: Date): Promise<void> {
  const r = await lockRequest(tx, orgId, requestId);
  if (r.state !== "awaiting_approval") throw new ConflictError();
  const missing = await missingRoles(tx, orgId, r), approver = await findEmployee(tx, orgId, email), employee = (await getEmployee(tx, orgId, r.employeeId))!;
  if (!missing.length) throw new ConflictError();
  const me = (await listMembers(orgId)).find((m) => m.userId === member.userId);
  if (me?.email.toLowerCase() === employee.email) throw new AccessError("You cannot choose who approves your own request.");
  if (!approver?.active) throw new AccessError("There is no active employee with this email address.");
  if (approver.id === employee.id) throw new AccessError("Employees cannot approve their own request.");
  if ((await approvalsOf(tx, orgId, r.id)).some((a) => a.approverId === approver.id)) throw new AccessError("This person is already asked. Choose someone else.");
  await askApprover(tx, orgId, r, approver.id, missing[0], now);
  await tx.update(accessRequests).set({ stateSince: now, remindedAt: null, itToldAt: null, ...(missing.length === 1 && { problem: null }) }).where(byId(orgId, r.id));
  await audit(tx, orgId, r.ticketId, { type: "user", id: member.userId }, "access.approver_chosen", { ...facts(r), approverId: approver.id, role: missing[0] });
}

const approvalsOf = (tx: Tx, orgId: string, requestId: string): Promise<Approval[]> =>
  tx.select().from(approvals).where(and(eq(approvals.orgId, orgId), eq(approvals.accessRequestId, requestId)));

async function missingRoles(tx: Tx, orgId: string, r: Request): Promise<ApproverRole[]> {
  const given = (await approvalsOf(tx, orgId, r.id)).map((a) => a.role);
  return rolesFor(await getSystem(tx, orgId, r.systemId)).filter((role) => !given.includes(role));
}

/** Locks the ticket first, as everything else does, so two decisions happen one after the other. */
async function lockRequest(tx: Tx, orgId: string, requestId: string): Promise<Request> {
  const [found] = await tx.select({ ticketId: accessRequests.ticketId }).from(accessRequests).where(byId(orgId, requestId));
  if (!found) throw new NotFoundError("Access request");
  await lockTicket(tx, orgId, found.ticketId);
  return (await requestOf(tx, orgId, found.ticketId))!;
}

/** Records one approver's decision about exactly the request with this hash. The caller has checked who is deciding. */
export async function decideAccess(
  tx: Tx, orgId: string, approvalId: string, decision: "approved" | "denied", paramsHash: string, now: Date, comment = "",
): Promise<AccessState> {
  const [given] = await tx.select({ requestId: approvals.accessRequestId }).from(approvals).where(and(eq(approvals.orgId, orgId), eq(approvals.id, approvalId)));
  if (!given) throw new ConflictError();
  const r = await lockRequest(tx, orgId, given.requestId);
  const all = await approvalsOf(tx, orgId, r.id), mine = all.find((a) => a.id === approvalId);
  const approver = await getEmployee(tx, orgId, mine?.approverId ?? null), employee = await getEmployee(tx, orgId, r.employeeId);
  if (r.state !== "awaiting_approval" || !mine || mine.decision || r.paramsHash !== paramsHash || mine.paramsHash !== paramsHash
    || !approver?.active || !employee?.active || approver.id === employee.id) throw new ConflictError();
  await tx.update(approvals).set({ decision, decidedAt: now, comment: comment.trim().slice(0, 1000) || null, codeHash: null })
    .where(and(eq(approvals.orgId, orgId), eq(approvals.id, approvalId)));
  const actor: Actor = { type: "system", id: "approver" }, who = { approverId: approver.id, role: mine.role };
  await audit(tx, orgId, r.ticketId, actor, "access.decision", { ...facts(r), ...who, decision });
  if (decision === "denied") {
    await setState(tx, orgId, r, "denied", now, actor, {}, who);
    const wanted = await getSystem(tx, orgId, r.systemId), ticket = await lockTicket(tx, orgId, r.ticketId);
    await sendNotice(tx, ticket, `Your request for access to ${wanted.name} (${r.level}) was not approved. If you have questions, reply to this message.`, now);
    return "denied";
  }
  const roles = rolesFor(await getSystem(tx, orgId, r.systemId));
  if (!roles.every((role) => all.some((a) => a.role === role && (a.id === approvalId || a.decision === "approved")))) return "awaiting_approval";
  await setState(tx, orgId, r, "approved", now, actor);
  return "approved";
}

/** IT staff granted the access. Tells the employee, and asks whether it works. */
export async function markProvisioned(tx: Tx, orgId: string, requestId: string, member: Member, note: string, now: Date): Promise<void> {
  const r = await lockRequest(tx, orgId, requestId);
  if (r.state !== "approved" || !(await getEmployee(tx, orgId, r.employeeId))?.active) throw new ConflictError();
  const actor: Actor = { type: "user", id: member.userId };
  await setState(tx, orgId, r, "provisioned", now, actor, { provisionedBy: member.userId, note: note.trim().slice(0, 1000) || null });
  const ticket = await lockTicket(tx, orgId, r.ticketId), wanted = await getSystem(tx, orgId, r.systemId);
  if (!ticket.firstRespondedAt) await tx.update(tickets).set({ firstRespondedAt: now }).where(and(eq(tickets.orgId, orgId), eq(tickets.id, ticket.id)));
  const asked = await sendNotice(tx, ticket, `Your access to ${wanted.name} (${r.level}) is ready${r.expiresOn ? `. It ends on ${r.expiresOn}` : ""}.\n\n${QUESTION}`, now);
  await updateTicket(tx, orgId, r.ticketId, { status: "solved" }, actor, now, asked);
}

/** After the directory changed: approvers who left are replaced by IT, and requests of people who left end. */
export async function rerouteAfterChanges(tx: Tx, orgId: string, now: Date): Promise<void> {
  const open = await tx.select({ id: accessRequests.id }).from(accessRequests)
    .where(and(eq(accessRequests.orgId, orgId), inArray(accessRequests.state, ["unconfirmed", "awaiting_approval", "approved"])));
  for (const { id } of open) {
    const r = await lockRequest(tx, orgId, id);
    if (!(await getEmployee(tx, orgId, r.employeeId))?.active) {
      await dropApprovals(tx, orgId, id);
      await setState(tx, orgId, r, "expired", now, system, { problem: "The employee has left." });
      continue;
    }
    if (r.state !== "awaiting_approval") continue;
    const gone: string[] = [];
    for (const a of await approvalsOf(tx, orgId, id)) if (!a.decision && !(await getEmployee(tx, orgId, a.approverId))?.active) gone.push(a.id);
    if (!gone.length) continue;
    await dropApprovals(tx, orgId, id, gone);
    await tx.update(accessRequests).set({ problem: "Someone who had to approve this has left. Choose who approves instead." }).where(byId(orgId, id));
    await enqueue(tx, "access-mail", { orgId, kind: "it", id });
  }
}

/** Reminders, expiry, and tickets for access that has ended. Runs often, and each step happens once. */
export async function checkAccess(tx: Tx, orgId: string, now: Date): Promise<void> {
  const before = (ms: number) => new Date(now.getTime() - ms);
  const waiting = await tx.select({ id: accessRequests.id }).from(accessRequests).where(and(eq(accessRequests.orgId, orgId),
    inArray(accessRequests.state, ["unconfirmed", "awaiting_approval"]), lte(accessRequests.stateSince, before(REMIND_AFTER))));
  for (const { id } of waiting) {
    const r = await lockRequest(tx, orgId, id), since = r.stateSince;
    if (since <= before(EXPIRES_AFTER) && (r.state === "unconfirmed" || r.state === "awaiting_approval")) {
      await dropApprovals(tx, orgId, id);
      await setState(tx, orgId, r, "expired", now, system, { problem: r.state === "unconfirmed" ? "The employee did not confirm it within 7 days." : "It was not approved within 7 days." });
      // Someone who never confirmed may not have asked.
      if (r.state === "awaiting_approval") await sendNotice(tx, await lockTicket(tx, orgId, r.ticketId),
        `Your request for access to ${(await getSystem(tx, orgId, r.systemId)).name} (${r.level}) was not approved within 7 days, so it has ended. If you still need it, reply to this message.`, now);
    } else if (r.state === "awaiting_approval") {
      if (!r.remindedAt) for (const a of await approvalsOf(tx, orgId, id)) if (!a.decision) await enqueue(tx, "access-mail", { orgId, kind: "remind", id: a.id });
      const tellIt = !r.itToldAt && since <= before(TELL_IT_AFTER);
      if (tellIt) await enqueue(tx, "access-mail", { orgId, kind: "it", id });
      if (!r.remindedAt || tellIt) await tx.update(accessRequests).set({ remindedAt: r.remindedAt ?? now, ...(tellIt && { itToldAt: now }) }).where(byId(orgId, id));
    }
  }
  const ended = await tx.select({ id: accessRequests.id }).from(accessRequests).where(and(eq(accessRequests.orgId, orgId),
    eq(accessRequests.state, "provisioned"), lte(accessRequests.expiresOn, day(now)), isNull(accessRequests.removalTicketId)));
  for (const { id } of ended) await openRemoval(tx, orgId, id, now);
}

async function openRemoval(tx: Tx, orgId: string, requestId: string, now: Date): Promise<void> {
  // Not the ticket's lock: it may have been erased since, and the access must still be removed.
  const [r] = await tx.select().from(accessRequests).where(byId(orgId, requestId)).for("update");
  if (r.removalTicketId) return;
  const [{ number, contactId }] = await tx.select({ number: tickets.number, contactId: tickets.contactId }).from(tickets).where(and(eq(tickets.orgId, orgId), eq(tickets.id, r.ticketId)));
  const wanted = await getSystem(tx, orgId, r.systemId), who = (await getEmployee(tx, orgId, r.employeeId))!;
  const removal = await insertTicket(tx, orgId, { subject: `Remove access to ${wanted.name} (${r.level}) for ${who.name}. It ended on ${r.expiresOn}. See #${number}`, contactId, status: "open", now });
  await tx.update(accessRequests).set({ removalTicketId: removal.id }).where(byId(orgId, requestId));
  await enqueue(tx, "sla-check", { orgId, ticketId: removal.id, kind: "resolution" }, { startAfter: removal.resolutionDueAt });
  await audit(tx, orgId, removal.id, system, "access.removal_due", facts(r));
}

// ---- The approver's page

export type ApprovalView = {
  orgId: string; approvalId: string; paramsHash: string; approverEmail: string; employee: { name: string; email: string }; details: string;
  /** For sensitive systems, whoever controls the mailbox alone must not be able to approve. */
  mustSignIn: boolean; decision: "approved" | "denied" | null; open: boolean;
};

/** What an approver's link is about. Null when it is unknown, expired or void. Changes nothing. */
export async function findApproval(token: string): Promise<ApprovalView | null> {
  const found = await findOrg("approval_link", token);
  return found && withTenant(found.orgId, (tx) => viewApproval(tx, found.orgId, found.targetId));
}

export async function viewApproval(tx: Tx, orgId: string, approvalId: string): Promise<ApprovalView | null> {
  const [row] = await tx.select({ a: approvals, r: accessRequests, s: systems }).from(approvals)
    .innerJoin(accessRequests, and(eq(accessRequests.orgId, approvals.orgId), eq(accessRequests.id, approvals.accessRequestId)))
    .innerJoin(systems, and(eq(systems.orgId, accessRequests.orgId), eq(systems.id, accessRequests.systemId)))
    .where(and(eq(approvals.orgId, orgId), eq(approvals.id, approvalId)));
  if (!row) return null;
  const approver = (await getEmployee(tx, orgId, row.a.approverId))!, employee = (await getEmployee(tx, orgId, row.r.employeeId))!;
  return { orgId, approvalId, paramsHash: row.a.paramsHash, approverEmail: approver.email, employee: { name: employee.name, email: employee.email },
    details: lines(row.r, row.s.name), mustSignIn: row.s.sensitivity === "sensitive", decision: row.a.decision,
    open: row.r.state === "awaiting_approval" && !row.a.decision && approver.active };
}

const codeHash = (approvalId: string, code: string) => createHmac("sha256", env.BETTER_AUTH_SECRET).update(`code:${approvalId}:${code}`).digest("hex");
const oneApproval = (orgId: string, id: string) => and(eq(approvals.orgId, orgId), eq(approvals.id, id));

/** Queues a new code to the approver's directory address. Limits how many, so codes cannot be guessed or used to fill a mailbox. */
export async function requestCode(tx: Tx, orgId: string, approvalId: string, now: Date): Promise<"sent" | "wait" | "none_left"> {
  const [a] = await tx.select().from(approvals).where(oneApproval(orgId, approvalId)).for("update");
  if (!a || a.decision || a.codesSent >= MAX_CODES) return "none_left";
  if (a.codeExpiresAt && a.codeExpiresAt.getTime() - CODE_LASTS + CODE_PAUSE > now.getTime()) return "wait";
  await tx.update(approvals).set({ codesSent: a.codesSent + 1, codeHash: null, codeAttempts: 0, codeExpiresAt: new Date(now.getTime() + CODE_LASTS) }).where(oneApproval(orgId, approvalId));
  await enqueue(tx, "access-mail", { orgId, kind: "code", id: approvalId });
  return "sent";
}

/** Makes the code just before it is sent, so that only the email ever holds it. */
export async function makeCode(tx: Tx, orgId: string, approvalId: string, now: Date): Promise<string> {
  const code = String(randomInt(1_000_000)).padStart(6, "0");
  await tx.update(approvals).set({ codeHash: codeHash(approvalId, code), codeExpiresAt: new Date(now.getTime() + CODE_LASTS) }).where(oneApproval(orgId, approvalId));
  return code;
}

/** Checks a code and counts the attempt. A right code can be used once more only if nothing was decided with it. */
export async function checkCode(tx: Tx, orgId: string, approvalId: string, code: string, now: Date): Promise<boolean> {
  const [a] = await tx.update(approvals).set({ codeAttempts: sql`${approvals.codeAttempts} + 1` }).where(oneApproval(orgId, approvalId)).returning();
  if (!a?.codeHash || !a.codeExpiresAt || a.codeExpiresAt <= now || a.codeAttempts > CODE_ATTEMPTS) return false;
  return timingSafeEqual(Buffer.from(a.codeHash), Buffer.from(codeHash(approvalId, code.replace(/\s/g, ""))));
}

// ---- The teammate's view

export type AccessView = NonNullable<Awaited<ReturnType<typeof accessFor>>>;

export async function accessFor(tx: Tx, orgId: string, ticketId: string) {
  const r = await requestOf(tx, orgId, ticketId);
  if (!r) return null;
  const wanted = await getSystem(tx, orgId, r.systemId);
  const asked = await Promise.all((await approvalsOf(tx, orgId, r.id)).map(async (a) => ({
    role: a.role, decision: a.decision, comment: a.comment, decidedAt: a.decidedAt, name: (await getEmployee(tx, orgId, a.approverId))!.name })));
  return { id: r.id, state: r.state, system: wanted.name, systemId: r.systemId, level: r.level, reason: r.reason, expiresOn: r.expiresOn, problem: r.problem,
    note: r.note, approvals: asked, needsApprover: r.state === "awaiting_approval" && asked.length < rolesFor(wanted).length };
}
