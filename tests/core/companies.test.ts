import { CompanyError, listCompanies, readDomain, saveCompany, type Company } from "../../src/core/companies";
import { NotFoundError } from "../../src/core/errors";
import { withTenant } from "../../src/db/tenant";
import { resetDb } from "../helpers/db";
import { ticketFrom } from "../helpers/tickets";

beforeEach(resetDb);
const save = (c: Partial<Company> = {}, org = "org_a") => withTenant(org, (tx) => saveCompany(tx, org, "u1", { name: "X Ltd", domain: "x.com", tier: "vip", ...c }));
const list = (org = "org_a") => withTenant(org, (tx) => listCompanies(tx, org));

test("a domain is read from what people paste", () => {
  for (const typed of ["acme.com", "@Acme.com", "dana@acme.com", "https://acme.com/about"]) expect(readDomain(typed)).toBe("acme.com");
  for (const typed of ["", "acme", "a b.com", "-a.com", "acme.com'", ".com"]) expect(readDomain(typed)).toBeNull();
});

test("people who wrote before belong to it, and follow when the domain changes", async () => {
  await ticketFrom("Hi"); await ticketFrom("Hi", { email: "a@sub.x.com" }); await ticketFrom("Hi", { email: "b@y.com" }); await ticketFrom("Hi", { orgId: "org_b" });
  await save();
  const [company] = await list();
  expect(company).toMatchObject({ name: "X Ltd", tier: "vip", people: 1 });
  await ticketFrom("Hi", { email: "new@x.com" });
  expect((await list())[0].people).toBe(2);
  await save({ id: company.id, domain: "y.com", tier: "standard" });
  expect(await list()).toEqual([expect.objectContaining({ domain: "y.com", tier: "standard", people: 1 })]);
  expect(await list("org_b")).toEqual([]);
});

test("public email domains, a domain used twice, and another organisation's company are refused", async () => {
  await expect(save({ domain: "gmail.com" })).rejects.toThrow(CompanyError);
  await save();
  await expect(save({ name: "Again" })).rejects.toThrow("X Ltd already has this domain.");
  await expect(save({ id: (await list())[0].id }, "org_b")).rejects.toThrow(NotFoundError);
});
