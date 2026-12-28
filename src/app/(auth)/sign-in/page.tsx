import Link from "next/link";
import { SignInForm } from "../forms";

export default async function SignIn({ searchParams }: PageProps<"/sign-in">) {
  const { invite } = await searchParams;
  const id = typeof invite === "string" ? invite : undefined;
  return (
    <>
      <h1 className="text-2xl font-semibold">Sign in</h1>
      <SignInForm invite={id} />
      <p><Link className="link" href="/forgot-password">Forgot your password?</Link></p>
      <p>New here? <Link className="link" href={id ? `/sign-up?invite=${encodeURIComponent(id)}` : "/sign-up"}>Create an account</Link></p>
    </>
  );
}
