"use server";

import { revalidatePath } from "next/cache";
import { answerOrderQuestion } from "../../../core/shopper";

/** The link itself is the permission, so there is no session here. */
export async function answerAction(token: string, itWasMe: boolean): Promise<void> {
  await answerOrderQuestion(String(token), itWasMe === true, new Date());
  revalidatePath("/order/[token]", "page");
}
