import { hasTwoFactor, requireMember } from "../../../../auth/session";
import { TwoStep } from "./two-step";

export default async function Security() {
  await requireMember();
  return (
    <main className="mx-auto max-w-2xl space-y-6 p-6">
      <h1 className="text-2xl font-semibold">Two-step sign-in</h1>
      <p>After your password, you also type a code from an authenticator app on your phone. A stolen password alone then opens nothing. Admins need this to turn on automatic replies.</p>
      <TwoStep enabled={await hasTwoFactor()} />
    </main>
  );
}
