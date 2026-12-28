"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { authClient } from "../../../../auth/client";
import { AuthForm, CODE, CURRENT_PASSWORD } from "../../../auth-form";

export function TwoStep({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const [setup, setSetup] = useState<{ uri: string; backupCodes: string[] }>();
  if (enabled) return (
    <>
      <p role="status">Two-step sign-in is on.</p>
      <AuthForm key="off" button="Turn off" fields={[CURRENT_PASSWORD]} submit={async (v) => {
        const { error } = await authClient.twoFactor.disable({ password: v.password });
        if (!error) { setSetup(undefined); router.refresh(); }
        return { error };
      }} />
    </>
  );
  if (!setup) return <AuthForm key="on" button="Set up" fields={[CURRENT_PASSWORD]} submit={async (v) => {
    const { data, error } = await authClient.twoFactor.enable({ password: v.password });
    if (data?.method === "totp") setSetup({ uri: data.totpURI, backupCodes: data.backupCodes });
    return { error };
  }} />;
  return (
    <ol className="list-decimal space-y-6 pl-5">
      <li className="space-y-2">
        <p>In your authenticator app, add an account and choose to enter a key. On your phone, you can <a className="link" href={setup.uri}>open the app directly</a>.</p>
        <p>Key: <code data-testid="key" className="wrap-anywhere">{new URL(setup.uri).searchParams.get("secret")}</code></p>
      </li>
      <li className="space-y-2">
        <p>Keep these backup codes somewhere safe. Each one signs you in once if you lose your phone. They are not shown again.</p>
        <ul aria-label="Backup codes" className="grid grid-cols-2 gap-1 font-mono">{setup.backupCodes.map((c) => <li key={c}>{c}</li>)}</ul>
      </li>
      <li>
        <AuthForm key="verify" button="Turn on" fields={[CODE]} submit={async (v) => {
          const { error } = await authClient.twoFactor.verifyTotp({ code: v.code });
          // Whoever else is signed in as this person never gave a code.
          if (!error) { await authClient.revokeOtherSessions(); router.refresh(); }
          return { error };
        }} />
      </li>
    </ol>
  );
}
