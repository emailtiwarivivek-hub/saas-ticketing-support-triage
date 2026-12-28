import { and, eq } from "drizzle-orm";
import { member, organization, user } from "../db/auth-schema";
import { systemDb } from "../db/client";

export const isValidSlug = (slug: string) => /^[a-z0-9-]{3,40}$/.test(slug);

export async function findOrgBySlug(slug: string): Promise<{ id: string; slug: string; name: string } | null> {
  const [org] = await systemDb
    .select({ id: organization.id, slug: organization.slug, name: organization.name })
    .from(organization).where(eq(organization.slug, slug));
  return org ?? null;
}

export async function getOrg(orgId: string): Promise<{ id: string; slug: string; name: string } | null> {
  const [org] = await systemDb
    .select({ id: organization.id, slug: organization.slug, name: organization.name })
    .from(organization).where(eq(organization.id, orgId));
  return org ?? null;
}

export async function listMembers(orgId: string): Promise<{ userId: string; name: string; email: string }[]> {
  return systemDb
    .select({ userId: user.id, name: user.name, email: user.email })
    .from(member).innerJoin(user, eq(user.id, member.userId))
    .where(eq(member.organizationId, orgId)).orderBy(user.name);
}

export async function listAdminEmails(orgId: string): Promise<string[]> {
  const rows = await systemDb.select({ email: user.email, role: member.role })
    .from(member).innerJoin(user, eq(user.id, member.userId)).where(eq(member.organizationId, orgId));
  return rows.filter((m) => /\b(owner|admin)\b/.test(m.role)).map((m) => m.email);
}

export async function isMember(orgId: string, userId: string): Promise<boolean> {
  const rows = await systemDb.select({ id: member.id }).from(member)
    .where(and(eq(member.organizationId, orgId), eq(member.userId, userId)));
  return rows.length > 0;
}
