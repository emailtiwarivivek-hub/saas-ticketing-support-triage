import { and, count, eq, ne, sql } from "drizzle-orm";
import { accounts, contacts } from "../db/schema";
import type { Tx } from "../db/tenant";
import { audit } from "./audit";
import { NotFoundError } from "./errors";

export type Company = { id?: string; name: string; domain: string; tier: "standard" | "vip" };
/** The message is safe to show. */
export class CompanyError extends Error { override name = "CompanyError"; }

// Everyone can get an address here, so one of these would turn strangers into one company.
const PUBLIC = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "icloud.com", "me.com", "aol.com", "gmx.de", "gmx.net", "web.de", "proton.me", "protonmail.com", "mail.com", "zoho.com", "yandex.com"]);

/** "acme.com" from "@Acme.com", "dana@acme.com" or "https://acme.com/x". Null for what is no domain. */
export function readDomain(typed: string): string | null {
  const domain = typed.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").split("@").at(-1)!;
  return /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(domain) ? domain : null;
}

export const listCompanies = (tx: Tx, orgId: string) => tx.select({ id: accounts.id, name: accounts.name, domain: accounts.domain, tier: accounts.tier, people: count(contacts.id) })
  .from(accounts).leftJoin(contacts, and(eq(contacts.orgId, accounts.orgId), eq(contacts.accountId, accounts.id)))
  .where(eq(accounts.orgId, orgId)).groupBy(accounts.id).orderBy(accounts.name);

/** Saves a company, and everyone who already wrote from its domain belongs to it from now on. */
export async function saveCompany(tx: Tx, orgId: string, userId: string, { id, ...company }: Company): Promise<void> {
  if (PUBLIC.has(company.domain)) throw new CompanyError(`Anyone can have an address at ${company.domain}, so it cannot stand for one company.`);
  const [taken] = await tx.select({ name: accounts.name }).from(accounts).where(and(eq(accounts.orgId, orgId), eq(accounts.domain, company.domain), id ? ne(accounts.id, id) : undefined));
  if (taken) throw new CompanyError(`${taken.name} already has this domain.`);
  const [saved] = id ? await tx.update(accounts).set(company).where(and(eq(accounts.orgId, orgId), eq(accounts.id, id))).returning({ id: accounts.id })
    : await tx.insert(accounts).values({ orgId, ...company }).returning({ id: accounts.id });
  if (!saved) throw new NotFoundError("Company");
  await tx.update(contacts).set({ accountId: null }).where(and(eq(contacts.orgId, orgId), eq(contacts.accountId, saved.id)));
  await tx.update(contacts).set({ accountId: saved.id }).where(and(eq(contacts.orgId, orgId), sql`split_part(${contacts.email}, '@', -1) = ${company.domain}`));
  await audit(tx, orgId, null, { type: "user", id: userId }, "company.saved", { companyId: saved.id, tier: company.tier });
}
