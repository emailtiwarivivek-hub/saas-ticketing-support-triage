import { notFound } from "next/navigation";
import { findOrgBySlug } from "../../../auth/orgs";
import { ContactForm } from "./contact-form";

export default async function Form({ params }: PageProps<"/form/[slug]">) {
  const org = await findOrgBySlug((await params).slug);
  if (!org) notFound();
  return (
    <main className="mx-auto max-w-xl space-y-6 p-6">
      <h1 className="text-2xl font-semibold">Contact {org.name}</h1>
      <ContactForm slug={org.slug} />
    </main>
  );
}
