"use server";

import { revalidatePath } from "next/cache";
import { answerConfirmation } from "../../../core/requester";

/** The link itself is the permission, so there is no session here. */
export async function answerAction(token: string, wroteIt: boolean): Promise<void> {
  await answerConfirmation(String(token), wroteIt === true, new Date());
  revalidatePath("/confirm/[token]", "page");
}
