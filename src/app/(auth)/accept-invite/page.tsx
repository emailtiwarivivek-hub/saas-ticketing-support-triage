import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "../../../auth/server";
import { AcceptInviteForm } from "../forms";

export default async function AcceptInvite({ searchParams }: PageProps<"/accept-invite">) {
  const { id } = await searchParams;
  if (typeof id !== "string") redirect("/sign-in");
  const h = await headers();
  if (!(await auth.api.getSession({ headers: h }))) redirect(`/sign-in?invite=${encodeURIComponent(id)}`);
  const invite = await auth.api.getInvitation({ query: { id }, headers: h }).catch(() => null);
  return (
    <>
      <h1 className="text-2xl font-semibold">Accept invitation</h1>
      {invite
        ? <><p>You are invited to join {invite.organizationName}.</p><AcceptInviteForm id={id} /></>
        : <p>This invitation has expired, or it was sent to a different email address.</p>}
    </>
  );
}
