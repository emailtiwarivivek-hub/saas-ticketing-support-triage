import { and, eq } from "drizzle-orm";
import { assignApprover, checkAccess, checkCode, decideAccess, findApproval, markProvisioned, requestAccess, requestCode, requiredApprovers } from "../../src/core/access";
import { importEmployees } from "../../src/core/directory";
import { ConflictError } from "../../src/core/errors";
import { linkToken } from "../../src/core/links";
import { answerConfirmation } from "../../src/core/requester";
import { approvals, auditEvents, resolutions, tickets } from "../../src/db/schema";
import { withTenant, type Tx } from "../../src/db/tenant";
import { resetDb } from "../helpers/db";
import { accessMails, approvalsFor, askFor, confirmToken, employee, member, notices, request, orgRow, setUpIt, STAFF, systemId } from "../helpers/it";

const session = vi.hoisted(() => ({ email: null as string | null }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("../../src/auth/session", () => ({ isSignedInAs: async (email: string) => session.email === email }));
import { decideAction, sendCodeAction } from "../../src/app/approve/[token]/actions";

const inOrg = <T>(fn: (tx: Tx) => Promise<T>) => withTenant("org_a", fn);
const later = (hours: number) => new Date(Date.now() + hours * 3_600_000);
const confirmed = async (change = {}) => { const t = await askFor(change); expect(await answerConfirmation(await confirmToken(t.ticketId), true, new Date())).toBe(true); return t.ticketId; };
const decide = async (ticketId: string, index: number, decision: "approved" | "denied" = "approved", comment?: string) => {
  const a = (await approvalsFor(ticketId))[index];
  return inOrg((tx) => decideAccess(tx, "org_a", a.id, decision, a.paramsHash, new Date(), comment));
};
const PAYROLL = { system: "Payroll", level: "Read" };

beforeEach(async () => { await resetDb(); session.email = null; await setUpIt(); });

describe("who must approve", () => {
  const all = { e: { id: "e", active: true }, m: { id: "m", active: true }, o: { id: "o", active: true }, gone: { id: "gone", active: false } };
  const who = (managerId: string | null, ownerEmployeeId: string | null, sensitivity: "standard" | "sensitive" = "sensitive") =>
    requiredApprovers({ id: "e", managerId }, { sensitivity, ownerEmployeeId }, (id) => all[id as keyof typeof all]);
  test("the manager, and for sensitive systems the owner too", () => {
    expect(who("m", null, "standard")).toEqual({ approvers: [{ employeeId: "m", role: "manager" }], routeToIt: null });
    expect(who("m", "o")).toEqual({ approvers: [{ employeeId: "m", role: "manager" }, { employeeId: "o", role: "system_owner" }], routeToIt: null });
  });
  test("an employee can never approve their own request", () => {
    expect(who("m", "e")).toEqual({ approvers: [{ employeeId: "m", role: "manager" }], routeToIt: expect.stringContaining("cannot approve their own") });
    expect(who("e", null, "standard").approvers).toEqual([]);
  });
  test("a missing or inactive approver routes to IT with the reason, and so does one person in both roles", () => {
    expect(who(null, "o")).toEqual({ approvers: [{ employeeId: "o", role: "system_owner" }], routeToIt: expect.stringContaining("names no manager") });
    expect(who("gone", null, "standard").routeToIt).toContain("manager has left");
    expect(who("m", "m").routeToIt).toContain("cannot approve twice");
  });
});

test("a sensitive request needs both approvals, and the audit record shows the whole way", async () => {
  await orgRow();
  const id = await confirmed({ ...PAYROLL, temporary: true, endDate: "2099-01-31" });
  const mails = await accessMails();
  expect(mails.map((m) => m.to).sort()).toEqual(["max@acme.test", "ola@acme.test"]);
  expect(mails[0].text).toContain("System: Payroll\nAccess: Read\nReason: I write the sales pages\nUntil: 2099-01-31");
  expect(await decide(id, 0)).toBe("awaiting_approval");
  await expect(inOrg(async (tx) => markProvisioned(tx, "org_a", (await request(id))!.id, member, "", new Date()))).rejects.toThrow(ConflictError);
  expect(await decide(id, 1)).toBe("approved");
  await inOrg(async (tx) => markProvisioned(tx, "org_a", (await request(id))!.id, member, "Group payroll-read", new Date()));
  expect(await request(id)).toMatchObject({ state: "provisioned", provisionedBy: "u1", note: "Group payroll-read" });
  expect((await notices(id)).at(-1)).toMatch(/access to Payroll \(Read\) is ready. It ends on 2099-01-31.[^]*Did this solve your problem\?$/);
  expect((await inOrg((tx) => tx.select().from(resolutions)))[0]).toMatchObject({ state: "awaiting", ticketId: id });
  await expect(inOrg(async (tx) => markProvisioned(tx, "org_a", (await request(id))!.id, member, "", new Date()))).rejects.toThrow(ConflictError);

  const events = await inOrg((tx) => tx.select().from(auditEvents).where(eq(auditEvents.ticketId, id)).orderBy(auditEvents.createdAt));
  const access = events.filter((e) => /^(access|requester)\./.test(e.action));
  expect(access.map((e) => e.action)).toEqual(["access.requested", "requester.asked", "requester.confirmed", ...["access.approver_asked", "access.approver_asked"],
    "access.decision", "access.decision", "access.approved", "access.provisioned"]);
  const facts = { employeeId: (await employee("eve@acme.test")).id, systemId: await systemId("Payroll"), level: "Read", expiresOn: "2099-01-31" };
  for (const e of access.filter((e) => e.action.startsWith("access."))) expect(e.data).toMatchObject(facts);
  expect(access[5].data).toMatchObject({ approverId: (await employee("max@acme.test")).id, decision: "approved" });
  expect(access.at(-1)).toMatchObject({ actorType: "user", actorId: "u1" });
});

test("one denial ends the request, and the employee does not see the private comment", async () => {
  const id = await confirmed(PAYROLL);
  expect(await decide(id, 0, "denied", "She leaves next week")).toBe("denied");
  expect((await notices(id)).at(-1)).toBe("Your request for access to Payroll (Read) was not approved. If you have questions, reply to this message.");
  await expect(decide(id, 1)).rejects.toThrow(ConflictError);
  // The agent reading the same request again must not start it anew. A different one is a new request.
  const again = (level: string, type: "system" | "user") => inOrg(async (tx) => requestAccess(tx, "org_a", id, null, { systemId: await systemId("Payroll"), level, reason: "r", expiresOn: null }, { type, id: "x" }, new Date()));
  expect(await again("Read", "system")).toBe(false);
  expect(await again("Admin", "system")).toBe(true);
});

test("changing system, level or end date voids earlier approvals", async () => {
  const id = await confirmed(PAYROLL), [first, second] = await approvalsFor(id);
  await decide(id, 0);
  await inOrg(async (tx) => requestAccess(tx, "org_a", id, null, { systemId: await systemId("Payroll"), level: "Admin", reason: "r", expiresOn: null }, { type: "user", id: "u1" }, new Date()));
  expect(await request(id)).toMatchObject({ state: "unconfirmed", level: "Admin" });
  expect(await approvalsFor(id)).toEqual([]);
  expect(await findApproval(linkToken("approve", second.id))).toBeNull();
  await expect(inOrg((tx) => decideAccess(tx, "org_a", second.id, "approved", first.paramsHash, new Date()))).rejects.toThrow(ConflictError);
  // The employee must confirm the new details, and then both are asked again.
  await answerConfirmation(await confirmToken(id), true, new Date());
  expect((await approvalsFor(id)).map((a) => a.decision)).toEqual([null, null]);
  // An approval for other details does not count.
  await expect(inOrg(async (tx) => decideAccess(tx, "org_a", (await approvalsFor(id))[0].id, "approved", first.paramsHash, new Date()))).rejects.toThrow(ConflictError);
});

describe("the approver's link", () => {
  const link = async (id: string, index = 0) => linkToken("approve", (await approvalsFor(id))[index].id);
  const code = async () => /^\d{6}/.exec((await accessMails()).find((m) => m.subject.startsWith("Your code"))!.text)![0];

  test("opening it decides nothing, and it needs a code sent separately to the approver's directory address", async () => {
    const id = await confirmed(), token = await link(id);
    const view = (await findApproval(token))!;
    expect(view).toMatchObject({ open: true, mustSignIn: false, approverEmail: "max@acme.test", employee: { name: "Eve" } });
    expect((await request(id))!.state).toBe("awaiting_approval");
    await accessMails();
    const input = { paramsHash: view.paramsHash, decision: "approved" as const };
    expect(await decideAction(token, { ...input, code: "" })).toMatchObject({ error: expect.stringContaining("wrong") });
    expect(await sendCodeAction(token)).toEqual({ sent: true });
    const [mail] = await accessMails();
    expect(mail).toMatchObject({ to: "max@acme.test" });
    expect(await decideAction(token, { ...input, code: mail.text.slice(0, 6) })).toEqual({});
    expect((await request(id))!.state).toBe("approved");
    expect(await decideAction(token, { ...input, code: mail.text.slice(0, 6) })).toHaveProperty("error");
    expect(await findApproval("made-up")).toBeNull();
  });

  test("a code lasts 10 minutes and 5 attempts, and only so many are sent", async () => {
    const id = await confirmed(), [a] = await approvalsFor(id), token = await link(id);
    await sendCodeAction(token);
    const right = await code(), wrong = right === "000000" ? "111111" : "000000";
    const check = (c: string, now = new Date()) => inOrg((tx) => checkCode(tx, "org_a", a.id, c, now));
    expect(await check(right, later(0.2))).toBe(false);
    expect(await check(right)).toBe(true);
    for (let i = 0; i < 3; i++) expect(await check(wrong)).toBe(false);
    expect(await check(right)).toBe(false);
    expect(await sendCodeAction(token)).toMatchObject({ error: expect.stringContaining("less than a minute") });
    const results = [];
    for (let i = 1; i <= 10; i++) results.push(await inOrg((tx) => requestCode(tx, "org_a", a.id, later(i))));
    expect(results).toEqual([...Array(9).fill("sent"), "none_left"]);
  });

  test("approvers of sensitive systems must sign in with their own address", async () => {
    const id = await confirmed(PAYROLL), token = await link(id, 1), view = (await findApproval(token))!;
    expect(view).toMatchObject({ mustSignIn: true, approverEmail: "ola@acme.test" });
    session.email = "eve@acme.test";
    expect(await sendCodeAction(token)).toEqual({ error: "Sign in first." });
    expect(await decideAction(token, { code: "1", paramsHash: view.paramsHash, decision: "approved" })).toEqual({ error: "Sign in first." });
    session.email = "ola@acme.test";
    await accessMails();
    await sendCodeAction(token);
    expect(await decideAction(token, { code: await code(), paramsHash: view.paramsHash, decision: "approved" })).toEqual({});
    expect((await approvalsFor(id)).map((a) => a.decision)).toEqual([null, "approved"]);
  });
});

test("IT chooses an approver where the directory has none, but never the employee or the same person twice", async () => {
  await orgRow();
  await inOrg((tx) => importEmployees(tx, "org_a", "u1", STAFF.replace("eve@acme.test,Eve,Sales,max@acme.test", "eve@acme.test,Eve,Sales,"), true));
  const id = await confirmed(PAYROLL), r = (await request(id))!;
  expect(r.problem).toContain("names no manager");
  expect((await accessMails()).find((m) => m.subject.includes("needs your attention"))!.text).toContain("names no manager");
  const choose = (email: string) => inOrg((tx) => assignApprover(tx, "org_a", r.id, email, member, new Date()));
  await expect(choose("eve@acme.test")).rejects.toThrow(/own request/);
  await expect(choose("ola@acme.test")).rejects.toThrow(/already asked/);
  await expect(choose("nobody@acme.test")).rejects.toThrow(/no active employee/);
  await choose("zoe@acme.test");
  expect((await request(id))!.problem).toBeNull();
  await expect(choose("max@acme.test")).rejects.toThrow(ConflictError);
  await decide(id, 0);
  expect(await decide(id, 1)).toBe("approved");
});

test("an approver who leaves is replaced by IT, and a request ends when its employee leaves", async () => {
  const id = await confirmed(PAYROLL);
  await inOrg((tx) => importEmployees(tx, "org_a", "u1", STAFF.replace("max@acme.test,Max,Sales,ceo@acme.test\n", "").replace("Sales,max@acme.test", "Sales,"), true));
  expect((await approvalsFor(id)).map((a) => a.role)).toEqual(["system_owner"]);
  expect(await request(id)).toMatchObject({ state: "awaiting_approval", problem: expect.stringContaining("has left") });
  await inOrg((tx) => importEmployees(tx, "org_a", "u1", STAFF.replace(/eve.*\n/, ""), true));
  expect(await request(id)).toMatchObject({ state: "expired", problem: "The employee has left." });
});

test("a reminder goes out after 24 hours, IT is told after 48, and the request expires after 7 days", async () => {
  await orgRow();
  const id = await confirmed();
  await accessMails();
  const at = async (hours: number) => { await inOrg((tx) => checkAccess(tx, "org_a", later(hours))); return (await accessMails()).map((m) => m.subject); };
  expect(await at(23)).toEqual([]);
  expect(await at(25)).toEqual(["Reminder: Eve asks for access"]);
  expect(await at(26)).toEqual([]);
  expect(await at(49)).toEqual([expect.stringContaining("needs your attention")]);
  expect(await at(50)).toEqual([]);
  expect(await at(7 * 24 + 1)).toEqual([]);
  expect((await request(id))!.state).toBe("expired");
  expect((await notices(id)).at(-1)).toContain("was not approved within 7 days");
  await expect(decideLate(id)).rejects.toThrow();
});
const decideLate = async (id: string) => { const [a] = await approvalsFor(id); if (!a) throw new Error("void"); };

test("temporary access creates one removal ticket on its end date", async () => {
  const id = await confirmed({ temporary: true, endDate: later(48).toISOString().slice(0, 10) });
  await decide(id, 0);
  await inOrg(async (tx) => markProvisioned(tx, "org_a", (await request(id))!.id, member, "", new Date()));
  const removals = () => inOrg((tx) => tx.select().from(tickets).where(and(eq(tickets.orgId, "org_a"), eq(tickets.status, "open"))));
  await inOrg((tx) => checkAccess(tx, "org_a", later(20)));
  expect(await removals()).toHaveLength(0);
  await inOrg((tx) => checkAccess(tx, "org_a", later(49)));
  await inOrg((tx) => checkAccess(tx, "org_a", later(60)));
  expect(await removals()).toEqual([expect.objectContaining({ subject: expect.stringMatching(/^Remove access to Wiki \(Edit\) for Eve\. It ended on/) })]);
});

test("other organisations cannot see or decide anything", async () => {
  const id = await confirmed(), [a] = await approvalsFor(id);
  await expect(withTenant("org_b", (tx) => decideAccess(tx, "org_b", a.id, "approved", a.paramsHash, new Date()))).rejects.toThrow(ConflictError);
  expect(await withTenant("org_b", (tx) => tx.select().from(approvals))).toEqual([]);
});
