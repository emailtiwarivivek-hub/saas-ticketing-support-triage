import { eq, like } from "drizzle-orm";
import { setModeAction } from "../../src/app/(app)/settings/autonomy/actions";
import { auth } from "../../src/auth/server";
import { getMode } from "../../src/core/autonomy";
import { session, verification } from "../../src/db/auth-schema";
import { systemDb } from "../../src/db/client";
import { withTenant } from "../../src/db/tenant";
import { createOrg, signedInUser } from "../helpers/auth";
import { earn } from "../helpers/autonomy";
import { resetDb } from "../helpers/db";
import { code } from "../helpers/totp";

const request = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => request.headers, cookies: async () => ({ set: () => {} }) }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${to}`); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const email = "owner@acme.com", password = "correct horse battery";
const cookies = (h: Headers) => new Headers({ cookie: h.getSetCookie().map((c) => c.split(";")[0]).join("; ") });

beforeEach(async () => { await resetDb(); request.headers = new Headers(); });

async function turnOn(headers: Headers) {
  const setup = await auth.api.enableTwoFactor({ body: { password }, headers });
  if (setup.method !== "totp") throw new Error("expected an app key");
  const key = new URL(setup.totpURI).searchParams.get("secret")!;
  const done = await auth.api.verifyTOTP({ body: { code: await code(key) }, headers, returnHeaders: true });
  return { key, headers: cookies(done.headers) };
}

test("a password alone, also a new one after a reset, no longer signs in", async () => {
  const owner = await signedInUser(email);
  const { key } = await turnOn(owner.headers);
  await systemDb.delete(session).where(eq(session.userId, owner.id));
  await auth.api.requestPasswordReset({ body: { email } });
  const [{ identifier }] = await systemDb.select().from(verification).where(like(verification.identifier, "reset-password:%"));
  await auth.api.resetPassword({ body: { newPassword: "a new long password", token: identifier.split(":")[1] } });

  const first = await auth.api.signInEmail({ body: { email, password: "a new long password" }, returnHeaders: true });
  expect(first.response).toMatchObject({ twoFactorRedirect: true });
  expect(await systemDb.select().from(session)).toEqual([]);
  const headers = cookies(first.headers);
  await expect(auth.api.verifyTOTP({ body: { code: "000000" }, headers })).rejects.toThrow(/invalid/i);
  await auth.api.verifyTOTP({ body: { code: await code(key) }, headers });
  expect(await systemDb.select().from(session)).toHaveLength(1);
});

test("automatic replies can be turned on only by an admin with two-step sign-in", async () => {
  const owner = await signedInUser(email);
  const org = await createOrg(owner, "acme");
  await earn(org.id, 50);
  const mode = () => withTenant(org.id, (tx) => getMode(tx, org.id, "how_to"));
  const set = async (value: string) => { const f = new FormData(); f.set("ticketType", "how_to"); f.set("mode", value); await setModeAction(f); };
  request.headers = owner.headers;
  await set("approve");
  await expect(set("auto")).rejects.toThrow("two-step");
  expect(await mode()).toBe("approve");
  request.headers = (await turnOn(owner.headers)).headers;
  await set("auto");
  expect(await mode()).toBe("auto");
});
