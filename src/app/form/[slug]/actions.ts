"use server";

import { headers } from "next/headers";
import { submitForm } from "../../../connectors/form/submit";
import { env } from "../../../env";

export async function submitFormAction(slug: string, _before: unknown, form: FormData): Promise<{ error?: string; sent?: boolean }> {
  const ip = (await headers()).get(env.CLIENT_IP_HEADER)?.split(",").at(-1)?.trim() || "unknown";
  const { error } = await submitForm(String(slug), Object.fromEntries(form), ip, new Date());
  return error ? { error } : { sent: true };
}
