"use server";

import { headers } from "next/headers";
import { submitForm } from "../../../connectors/form/submit";

export async function submitFormAction(slug: string, _before: unknown, form: FormData): Promise<{ error?: string; sent?: boolean }> {
  // shortcut: trusts the last address in the header, which is right behind one proxy, set this per host when deploying.
  const ip = (await headers()).get("x-forwarded-for")?.split(",").at(-1)?.trim() || "unknown";
  const { error } = await submitForm(String(slug), Object.fromEntries(form), ip, new Date());
  return error ? { error } : { sent: true };
}
