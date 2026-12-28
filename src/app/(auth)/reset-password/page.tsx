import Link from "next/link";
import { ResetPasswordForm } from "../forms";

export default async function ResetPassword({ searchParams }: PageProps<"/reset-password">) {
  const { token } = await searchParams;
  return (
    <>
      <h1 className="text-2xl font-semibold">Choose a new password</h1>
      {typeof token === "string"
        ? <ResetPasswordForm token={token} />
        : <p>This link has expired. <Link className="link" href="/forgot-password">Ask for a new one</Link></p>}
    </>
  );
}
