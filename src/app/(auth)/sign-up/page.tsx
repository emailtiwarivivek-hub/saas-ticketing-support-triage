import Link from "next/link";
import { SignUpForm } from "../forms";

export default async function SignUp({ searchParams }: PageProps<"/sign-up">) {
  const { invite } = await searchParams;
  const id = typeof invite === "string" ? invite : undefined;
  return (
    <>
      <h1 className="text-2xl font-semibold">Create an account</h1>
      <SignUpForm invite={id} />
      <p>Already have one? <Link className="link" href={id ? `/sign-in?invite=${encodeURIComponent(id)}` : "/sign-in"}>Sign in</Link></p>
    </>
  );
}
