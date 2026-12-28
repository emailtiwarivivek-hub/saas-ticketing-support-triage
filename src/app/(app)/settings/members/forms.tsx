"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { authClient } from "../../../../auth/client";
import { AuthForm, EMAIL } from "../../../auth-form";

// Better Auth checks on the server that the caller may manage this organisation.

export function InviteForm({ orgId }: { orgId: string }) {
  const [role, setRole] = useState<"member" | "admin">("member");
  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold">Invite someone</h2>
      <label className="block">
        Role
        <select className="field" value={role} onChange={(e) => setRole(e.target.value as typeof role)}>
          <option value="member">Member: works on tickets</option>
          <option value="admin">Admin: also manages members</option>
        </select>
      </label>
      <AuthForm button="Send invitation" fields={[EMAIL]} done="Invitation sent."
        submit={(v) => authClient.organization.inviteMember({ email: v.email, role, organizationId: orgId, resend: true })} />
    </section>
  );
}

export function RemoveButton({ email, orgId }: { email: string; orgId: string }) {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "confirm" | "busy" | "failed">("idle");
  if (state === "idle") return <button className="button-quiet" aria-label={`Remove ${email}`} onClick={() => setState("confirm")}>Remove</button>;
  return (
    <span className="flex items-center gap-2">
      {state === "failed" && <span role="alert" className="error">Could not remove.</span>}
      <button className="button-quiet" disabled={state === "busy"} onClick={async () => {
        setState("busy");
        const { error } = await authClient.organization.removeMember({ memberIdOrEmail: email, organizationId: orgId });
        if (error) setState("failed"); else router.refresh();
      }}>Confirm removal of {email}</button>
      <button className="button-quiet" onClick={() => setState("idle")}>Cancel</button>
    </span>
  );
}
