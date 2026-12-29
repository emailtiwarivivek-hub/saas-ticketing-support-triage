"use server";

import { headers } from "next/headers";
import { isSignedInAs } from "../../../auth/session";
import { submitForm } from "../../../connectors/form/submit";
import { env } from "../../../env";

export async function submitFormAction(slug: string, _before: unknown, form: FormData): Promise<{ error?: string; sent?: boolean }> {
  const ip = (await headers()).get(env.CLIENT_IP_HEADER)?.split(",").at(-1)?.trim() || "unknown";
  // Someone signed in with the address they write from needs no other proof that it is theirs.
  const signedIn = await isSignedInAs(String(form.get("email")).trim());
  const { error } = await submitForm(String(slug), Object.fromEntries(form), ip, new Date(), signedIn);
  return error ? { error } : { sent: true };
}
