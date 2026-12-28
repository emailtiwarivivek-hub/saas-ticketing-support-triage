import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "../../../auth/server";
import { env } from "../../../env";
import { CreateOrgForm } from "../forms";

export default async function Welcome() {
  if (!(await auth.api.getSession({ headers: await headers() }))) redirect("/sign-in");
  return (
    <>
      <h1 className="text-2xl font-semibold">Set up your organisation</h1>
      <p>Joining an existing team? Open the link in your invitation email instead.</p>
      <CreateOrgForm inboundDomain={env.INBOUND_DOMAIN} />
    </>
  );
}
