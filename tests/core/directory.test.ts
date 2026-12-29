import { importEmployees, parseCsv, previewImport } from "../../src/core/directory";
import { employees } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { resetDb } from "../helpers/db";

beforeEach(resetDb);
const HEAD = "email,name,department,manager_email\n";
const people = () => withTenant("org_a", (tx) => tx.select().from(employees).orderBy(employees.email));
const load = (csv: string, confirmed = false) => withTenant("org_a", (tx) => importEmployees(tx, "org_a", "u1", csv, confirmed));

test("an import shows a preview before anything changes", async () => {
  const csv = `${HEAD}Ann@x.com,Ann,IT,bob@x.com\nbob@x.com,"Bob ""B"" Lee, Jr",IT,`;
  expect(await withTenant("org_a", (tx) => previewImport(tx, "org_a", csv))).toMatchObject({ added: 2, updated: 0, deactivated: 0, errors: [] });
  expect(await people()).toEqual([]);
  expect(await load(csv)).toMatchObject({ saved: true, added: 2 });
  const [ann, bob] = await people();
  expect(ann).toMatchObject({ email: "ann@x.com", managerId: bob.id, active: true });
  expect(bob).toMatchObject({ name: 'Bob "B" Lee, Jr', managerId: null });
  expect(await load(csv)).toMatchObject({ added: 0, updated: 0, deactivated: 0 });
  expect(await load(csv.replace("Ann,IT,bob@x.com", "Ann,HR,"))).toMatchObject({ updated: 1 });
  expect((await people())[0]).toMatchObject({ department: "HR", managerId: null });
});

test("one bad row reports its number and nothing is saved", async () => {
  const result = await load(`${HEAD}ann@x.com,Ann,,\nnot an address,Bob,,\ncy@x.com,,,\nann@x.com,Ann,,\ndi@x.com,Di,,nobody@x.com`);
  expect(result).toMatchObject({ saved: false });
  expect(result.errors.map((e) => e.row)).toEqual([3, 4, 5, 6]);
  expect(await people()).toEqual([]);
  expect((await load("name;email\nAnn;ann@x.com")).errors).toEqual([{ row: 1, message: expect.stringContaining("manager_email") }]);
  expect((await load(HEAD)).errors).toHaveLength(1);
});

test("management loops are rejected", async () => {
  expect((await load(`${HEAD}a@x.com,A,,b@x.com\nb@x.com,B,,c@x.com\nc@x.com,C,,a@x.com\nd@x.com,D,,a@x.com`)).errors.map((e) => e.row)).toEqual([2, 3, 4]);
  expect((await load(`${HEAD}a@x.com,A,,a@x.com`)).errors.map((e) => e.row)).toEqual([2]);
});

test("people missing from a full import are deactivated, not deleted, and many of them need confirmation", async () => {
  const list = (n: number) => HEAD + Array.from({ length: n }, (_, i) => `p${i}@x.com,P${i},,`).join("\n");
  await load(list(10));
  expect(await load(list(8))).toMatchObject({ saved: true, deactivated: 2 });
  expect((await people()).filter((p) => !p.active)).toHaveLength(2);
  expect(await load(list(6))).toMatchObject({ saved: false, needsConfirmation: true, deactivated: 2 });
  expect((await people()).filter((p) => p.active)).toHaveLength(8);
  expect(await load(list(6), true)).toMatchObject({ saved: true });
  expect(await load(list(10))).toMatchObject({ added: 0, updated: 4 });
  expect((await people()).every((p) => p.active)).toBe(true);
});

test("CSV files from other programs can be read", () => {
  expect(parseCsv('\uFEFFa;b\r\n"x;1";"two\nlines"\r\n')).toEqual([["a", "b"], ["x;1", "two\nlines"], [""]]);
});
