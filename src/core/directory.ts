import { and, asc, count, eq, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import { employees, systems } from "../db/schema";
import type { Tx } from "../db/tenant";
import { rerouteAfterChanges } from "./access";
import { audit } from "./audit";
import { NotFoundError } from "./errors";

export type Employee = typeof employees.$inferSelect;
export type System = typeof systems.$inferSelect;
type Row = { email: string; name: string; department: string; manager: string | null };
export type ImportResult = {
  added: number; updated: number; deactivated: number; errors: { row: number; message: string }[];
  /** So many people would be deactivated that the file may be incomplete. */
  needsConfirmation: boolean;
};

/** The message is safe to show. */
export class DirectoryError extends Error { override name = "DirectoryError"; }

const MAX_ROWS = 10_000, MANY = 0.2;
const COLUMNS = ["email", "name", "department", "manager_email"];

/** What an import would do. Changes nothing. */
export async function previewImport(tx: Tx, orgId: string, csv: string): Promise<ImportResult & { rows: Row[] }> {
  const { rows, errors } = readEmployees(csv);
  const now = new Map((await tx.select().from(employees).where(eq(employees.orgId, orgId))).map((e) => [e.email, e]));
  const byId = new Map([...now.values()].map((e) => [e.id, e.email]));
  const changed = rows.filter((r) => {
    const e = now.get(r.email);
    return e && (!e.active || e.name !== r.name || e.department !== r.department || (e.managerId ? byId.get(e.managerId) : null) !== r.manager);
  });
  const listed = new Set(rows.map((r) => r.email)), active = [...now.values()].filter((e) => e.active);
  const deactivated = active.filter((e) => !listed.has(e.email)).length;
  return { rows, errors, added: rows.filter((r) => !now.has(r.email)).length, updated: changed.length, deactivated, needsConfirmation: deactivated > active.length * MANY };
}

/** Replaces the directory with a full list. Nothing is saved when a row is wrong, or when too many people would leave and `confirmed` is not set. */
export async function importEmployees(tx: Tx, orgId: string, userId: string, csv: string, confirmed = false): Promise<ImportResult & { saved: boolean }> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`employees:${orgId}`}))`);
  const { rows, ...result } = await previewImport(tx, orgId, csv);
  if (result.errors.length || (result.needsConfirmation && !confirmed)) return { ...result, saved: false };
  for (let i = 0; i < rows.length; i += 1000)
    await tx.insert(employees).values(rows.slice(i, i + 1000).map(({ email, name, department }) => ({ orgId, email, name, department })))
      .onConflictDoUpdate({ target: [employees.orgId, employees.email], set: { name: sql`excluded.name`, department: sql`excluded.department`, active: true } });
  const emails = rows.map((r) => r.email);
  await tx.execute(sql`update ${employees} e set manager_id = m.id
    from unnest(${sql.param(emails)}::text[], ${sql.param(rows.map((r) => r.manager))}::text[]) as x(email, manager)
    left join ${employees} m on m.org_id = ${orgId} and m.email = x.manager
    where e.org_id = ${orgId} and e.email = x.email`);
  await tx.update(employees).set({ active: false }).where(and(eq(employees.orgId, orgId), eq(employees.active, true), notInArray(employees.email, emails)));
  await rerouteAfterChanges(tx, orgId, new Date());
  const { added, updated, deactivated } = result;
  await audit(tx, orgId, null, { type: "user", id: userId }, "employees.imported", { added, updated, deactivated });
  return { ...result, saved: true };
}

/** Rows are numbered as a spreadsheet shows them, so the header is row 1. */
function readEmployees(csv: string): { rows: Row[]; errors: ImportResult["errors"] } {
  const [head = [], ...lines] = parseCsv(csv), at = COLUMNS.map((c) => head.findIndex((h) => h.trim().toLowerCase() === c));
  if (at.includes(-1)) return { rows: [], errors: [{ row: 1, message: `The first row must name the columns ${COLUMNS.join(", ")}.` }] };
  if (!lines.some((l) => l.some((v) => v.trim()))) return { rows: [], errors: [{ row: 1, message: "The file has no employees." }] };
  if (lines.length > MAX_ROWS) return { rows: [], errors: [{ row: MAX_ROWS + 1, message: `The file has more than ${MAX_ROWS} rows.` }] };
  const errors: ImportResult["errors"] = [], found = new Map<string, Row & { row: number }>();
  for (const [i, line] of lines.entries()) {
    if (!line.some((v) => v.trim())) continue;
    const row = i + 2, [email, name, department, manager] = at.map((c) => (line[c] ?? "").replaceAll("\0", "").trim().slice(0, 300));
    const wrong = (message: string) => { errors.push({ row, message }); };
    if (!z.email().safeParse(email).success) wrong("The email address is not valid.");
    else if (!name) wrong("The name is missing.");
    else if (found.has(email.toLowerCase())) wrong("This email address is listed twice.");
    else found.set(email.toLowerCase(), { row, email: email.toLowerCase(), name, department, manager: manager.toLowerCase() || null });
  }
  for (const r of found.values()) {
    if (r.manager && !found.has(r.manager)) errors.push({ row: r.row, message: "The manager is not in the file." });
    const above = new Set([r.email]);
    for (let m = r.manager; m; m = found.get(m)?.manager ?? null) {
      if (m === r.email) { errors.push({ row: r.row, message: "This person would be their own manager, directly or through others." }); break; }
      if (above.has(m)) break; // A loop further up, reported on its own rows.
      above.add(m);
    }
  }
  return { rows: [...found.values()].map(({ email, name, department, manager }) => ({ email, name, department, manager })), errors: errors.sort((a, b) => a.row - b.row) };
}

/** Commas or semicolons, quotes, and line breaks inside quotes. */
export function parseCsv(csv: string): string[][] {
  const text = csv.replace(/^\uFEFF/, ""), separator = /^[^\n,]*;/.test(text) ? ";" : ",";
  const rows: string[][] = [[""]];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i], row = rows.at(-1)!;
    if (quoted) {
      if (c !== '"') row[row.length - 1] += c;
      else if (text[i + 1] === '"') { row[row.length - 1] += '"'; i++; } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === separator) row.push("");
    else if (c === "\n") rows.push([""]);
    else if (c !== "\r") row[row.length - 1] += c;
  }
  return rows;
}

export async function findEmployee(tx: Tx, orgId: string, email: string): Promise<Employee | null> {
  const [row] = await tx.select().from(employees).where(and(eq(employees.orgId, orgId), eq(employees.email, email.trim().toLowerCase())));
  return row ?? null;
}

export async function countEmployees(tx: Tx, orgId: string): Promise<{ active: number; inactive: number }> {
  const rows = await tx.select({ active: employees.active, n: count() }).from(employees).where(eq(employees.orgId, orgId)).groupBy(employees.active);
  const of = (active: boolean) => rows.find((r) => r.active === active)?.n ?? 0;
  return { active: of(true), inactive: of(false) };
}

export async function saveSystem(tx: Tx, orgId: string, userId: string, input: {
  id?: string; name: string; owner: string; sensitivity: System["sensitivity"]; accessLevels: string[];
}): Promise<void> {
  const { id, name, sensitivity, accessLevels } = input;
  const owner = input.owner ? await findEmployee(tx, orgId, input.owner) : null;
  if (input.owner && !owner?.active) throw new DirectoryError("There is no active employee with this email address.");
  if (sensitivity === "sensitive" && !owner) throw new DirectoryError("A sensitive system needs an owner.");
  const [same] = await tx.select({ id: systems.id }).from(systems).where(and(eq(systems.orgId, orgId), eq(systems.name, name)));
  if (same && same.id !== id) throw new DirectoryError("There is already a system with this name.");
  const values = { name, sensitivity, accessLevels, ownerEmployeeId: owner?.id ?? null };
  const [saved] = id ? await tx.update(systems).set(values).where(and(eq(systems.orgId, orgId), eq(systems.id, id))).returning({ id: systems.id })
    : await tx.insert(systems).values({ orgId, ...values }).returning({ id: systems.id });
  if (!saved) throw new NotFoundError("System");
  await audit(tx, orgId, null, { type: "user", id: userId }, "system.saved", { systemId: saved.id, sensitivity, accessLevels, ownerId: values.ownerEmployeeId });
}

export const listSystems = (tx: Tx, orgId: string): Promise<System[]> =>
  tx.select().from(systems).where(eq(systems.orgId, orgId)).orderBy(asc(systems.name));
