"use client";

import { useState } from "react";
import { authClient } from "../../auth/client";
import { AuthForm, CODE, CURRENT_PASSWORD, EMAIL, NEW_PASSWORD } from "../auth-form";

// Only an invitation id is taken from the URL, so these links cannot send people to another site.
const next = (invite?: string) => (invite ? `/accept-invite?id=${encodeURIComponent(invite)}` : "/inbox");
type Result = { error?: { message?: string } | null };
async function thenGo(result: Promise<Result>, to: string): Promise<Result> {
  const { error } = await result;
  if (!error) window.location.assign(to);
  return { error };
}

export function SignInForm({ invite }: { invite?: string }) {
  const [step, setStep] = useState<"password" | "code" | "backup">("password");
  if (step === "password") return <AuthForm key={step} button="Sign in" fields={[EMAIL, CURRENT_PASSWORD]}
    submit={async (v) => {
      const { data, error } = await authClient.signIn.email({ email: v.email, password: v.password });
      if (!error && data && "twoFactorRedirect" in data) setStep("code");
      else if (!error) window.location.assign(next(invite));
      return { error };
    }} />;
  return (
    <>
      {step === "code"
        ? <AuthForm key={step} button="Continue" fields={[CODE]} submit={(v) => thenGo(authClient.twoFactor.verifyTotp({ code: v.code }), next(invite))} />
        : <AuthForm key={step} button="Continue" fields={[{ name: "code", label: "Backup code", autoComplete: "off", hint: "Each one works once" }]}
          submit={(v) => thenGo(authClient.twoFactor.verifyBackupCode({ code: v.code.trim() }), next(invite))} />}
      <button className="link" onClick={() => setStep(step === "code" ? "backup" : "code")}>{step === "code" ? "Use a backup code" : "Use your authenticator app"}</button>
    </>
  );
}

export function SignUpForm({ invite }: { invite?: string }) {
  return <AuthForm button="Create account"
    fields={[{ name: "name", label: "Your name", autoComplete: "name" }, EMAIL, NEW_PASSWORD]}
    submit={(v) => authClient.signUp.email({ name: v.name, email: v.email, password: v.password, callbackURL: next(invite) })}
    done="Check your email and open the link to confirm your address." />;
}

export function ForgotPasswordForm() {
  return <AuthForm button="Send reset link" fields={[EMAIL]}
    submit={(v) => authClient.requestPasswordReset({ email: v.email, redirectTo: "/reset-password" })}
    done="If that address has an account, a reset link is on its way." />;
}

export function ResetPasswordForm({ token }: { token: string }) {
  return <AuthForm button="Save password" fields={[NEW_PASSWORD]}
    submit={(v) => thenGo(authClient.resetPassword({ newPassword: v.password, token }), "/sign-in")} />;
}

export function CreateOrgForm({ inboundDomain }: { inboundDomain: string }) {
  return <AuthForm button="Create organisation"
    fields={[
      { name: "name", label: "Organisation name", autoComplete: "organization" },
      { name: "slug", label: "Support address", pattern: "[a-z0-9\\-]{3,40}",
        hint: `Becomes address@${inboundDomain}. 3-40 lowercase letters, numbers or hyphens. It cannot be changed later.` },
    ]}
    submit={(v) => thenGo(authClient.organization.create({ name: v.name, slug: v.slug }), "/inbox")} />;
}

export function AcceptInviteForm({ id }: { id: string }) {
  return <AuthForm button="Join organisation" fields={[]}
    submit={() => thenGo(authClient.organization.acceptInvitation({ invitationId: id }), "/inbox")} />;
}
