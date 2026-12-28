import { eq } from "drizzle-orm";
import { auth } from "../../src/auth/server";
import { user } from "../../src/db/auth-schema";
import { systemDb } from "../../src/db/client";

const password = "correct horse battery";

/** Signs up, confirms and signs in a user. Returns the headers of that session. */
export async function signedInUser(email: string): Promise<{ id: string; headers: Headers }> {
  await auth.api.signUpEmail({ body: { email, password, name: email.split("@")[0] } });
  const [row] = await systemDb.update(user).set({ emailVerified: true }).where(eq(user.email, email)).returning();
  const { headers } = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });
  const cookie = headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  return { id: row.id, headers: new Headers({ cookie }) };
}

export async function createOrg(owner: { headers: Headers }, slug: string) {
  const org = await auth.api.createOrganization({ body: { name: slug, slug }, headers: owner.headers });
  return org!;
}

/** Invites `email` with `role`, signs them up and accepts. */
export async function joinOrg(owner: { headers: Headers }, orgId: string, email: string, role: "admin" | "member") {
  const invite = await auth.api.createInvitation({ body: { email, role, organizationId: orgId }, headers: owner.headers });
  const joined = await signedInUser(email);
  await auth.api.acceptInvitation({ body: { invitationId: invite.id }, headers: joined.headers });
  return joined;
}
