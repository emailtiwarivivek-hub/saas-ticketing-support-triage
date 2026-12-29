import { asc, eq } from "drizzle-orm";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { ForbiddenError } from "../core/errors";
import { member } from "../db/auth-schema";
import { systemDb } from "../db/client";
import { auth } from "./server";

export type Role = "owner" | "admin" | "member";
export type Member = { userId: string; orgId: string; role: Role };

// Better Auth stores several roles as "admin,member"; the strongest one counts.
const strongestRole = (stored: string): Role => {
  const roles = stored.split(",");
  return roles.includes("owner") ? "owner" : roles.includes("admin") ? "admin" : "member";
};

/** Re-reads membership on every call, so removing someone takes effect at once. */
export async function requireMember(): Promise<Member> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const memberships = await systemDb.select().from(member)
    .where(eq(member.userId, session.user.id)).orderBy(asc(member.createdAt));
  const current =
    memberships.find((m) => m.organizationId === session.session.activeOrganizationId) ?? memberships[0];
  if (!current) redirect("/welcome");
  return { userId: session.user.id, orgId: current.organizationId, role: strongestRole(current.role) };
}

/** Whether the visitor is signed in with this address, in any organisation or none. */
export async function isSignedInAs(email: string): Promise<boolean> {
  const user = (await auth.api.getSession({ headers: await headers() }))?.user;
  return user?.emailVerified === true && user.email.toLowerCase() === email.toLowerCase();
}

/** Whether the signed-in person needs a code from their phone to sign in. */
export async function hasTwoFactor(): Promise<boolean> {
  const session = await auth.api.getSession({ headers: await headers() });
  return session?.user.twoFactorEnabled === true;
}

export function requireRole(member: Member, allowed: Role[]): void {
  if (!allowed.includes(member.role)) throw new ForbiddenError();
}
