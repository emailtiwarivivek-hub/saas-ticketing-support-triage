import { eq, like } from "drizzle-orm";
import { requireMember, requireRole } from "../../src/auth/session";
import { auth } from "../../src/auth/server";
import { ForbiddenError } from "../../src/core/errors";
import { member, verification } from "../../src/db/auth-schema";
import { systemDb } from "../../src/db/client";
import { createOrg, joinOrg, signedInUser } from "../helpers/auth";
import { resetDb } from "../helpers/db";

const request = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => request.headers }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${to}`); } }));

beforeEach(async () => { await resetDb(); request.headers = new Headers(); });

test("requireMember sends a signed-out visitor to sign in", async () => {
  await expect(requireMember()).rejects.toThrow("redirect /sign-in");
});

test("requireMember returns the organisation and role", async () => {
  const owner = await signedInUser("owner@acme.com");
  const org = await createOrg(owner, "acme");
  request.headers = owner.headers;
  expect(await requireMember()).toEqual({ userId: owner.id, orgId: org.id, role: "owner" });
});

test("requireMember rejects a session whose membership was removed", async () => {
  const owner = await signedInUser("owner@acme.com");
  const org = await createOrg(owner, "acme");
  const dana = await joinOrg(owner, org.id, "dana@acme.com", "member");
  request.headers = dana.headers;
  expect((await requireMember()).role).toBe("member");
  await systemDb.delete(member).where(eq(member.userId, dana.id));
  expect(await auth.api.getSession({ headers: dana.headers })).not.toBeNull();
  await expect(requireMember()).rejects.toThrow("redirect /welcome");
});

test("requireRole blocks a member from admin actions", () => {
  const as = (role: "member" | "admin") => ({ userId: "u", orgId: "o", role });
  expect(() => requireRole(as("member"), ["owner", "admin"])).toThrow(ForbiddenError);
  expect(() => requireRole(as("admin"), ["owner", "admin"])).not.toThrow();
});

test("one address allows 10 wrong passwords in 15 minutes, from anywhere, and a reset opens it again", async () => {
  await signedInUser("dana@acme.com");
  const attempt = (email: string, password: string) => auth.api.signInEmail({ body: { email, password } });
  for (let i = 0; i < 10; i++) await expect(attempt("dana@acme.com", "wrong password 1")).rejects.toThrow(/invalid/i);
  await expect(attempt("Dana@acme.com", "correct horse battery")).rejects.toThrow(/too many/i);
  // An address without an account answers the same way.
  for (let i = 0; i < 10; i++) await expect(attempt("nobody@acme.com", "wrong password 1")).rejects.toThrow(/invalid/i);
  await expect(attempt("nobody@acme.com", "wrong password 1")).rejects.toThrow(/too many/i);

  await auth.api.requestPasswordReset({ body: { email: "dana@acme.com" } });
  const [{ identifier }] = await systemDb.select().from(verification).where(like(verification.identifier, "reset-password:%"));
  await auth.api.resetPassword({ body: { newPassword: "a new long password", token: identifier.split(":")[1] } });
  expect((await attempt("dana@acme.com", "a new long password")).user.email).toBe("dana@acme.com");
});

test("a right password starts the count again", async () => {
  await signedInUser("dana@acme.com");
  const attempt = (password: string) => auth.api.signInEmail({ body: { email: "dana@acme.com", password } });
  for (let round = 0; round < 2; round++) {
    for (let i = 0; i < 9; i++) await expect(attempt("wrong password 1")).rejects.toThrow(/invalid/i);
    await attempt("correct horse battery");
  }
});
