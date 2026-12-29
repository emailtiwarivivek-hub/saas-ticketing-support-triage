import type { Metadata } from "next";
import Link from "next/link";
import { isSignedInAs } from "../../../auth/session";
import { findApproval } from "../../../core/access";
import { Decide } from "./decide";

export const metadata: Metadata = { title: "Access request", robots: "noindex", referrer: "no-referrer" };

/** Opening this page decides nothing. */
export default async function Approve({ params }: PageProps<"/approve/[token]">) {
  const { token } = await params;
  const view = await findApproval(token);
  const text = view?.decision === "approved" ? "You approved this request." : view?.decision === "denied" ? "You refused this request."
    : !view?.open ? "This request is no longer open, or it was changed. If it still needs you, there is a newer email." : null;
  const signedIn = text || !view!.mustSignIn || await isSignedInAs(view!.approverEmail);
  return (
    <main className="mx-auto max-w-xl space-y-6 p-6">
      <h1 className="text-2xl font-semibold">Access request</h1>
      {text ? <p role="status">{text}</p> : (
        <>
          <p className="wrap-anywhere">{view!.employee.name} ({view!.employee.email}) asks for:</p>
          <p className="whitespace-pre-wrap wrap-anywhere">{view!.details}</p>
          {signedIn ? <Decide token={token} paramsHash={view!.paramsHash} />
            : <p>This system is sensitive, so you must sign in as {view!.approverEmail} to decide. <Link className="link" href="/sign-in" target="_blank">Sign in</Link> or <Link className="link" href="/sign-up" target="_blank">create an account</Link>, then load this page again.</p>}
        </>
      )}
    </main>
  );
}
