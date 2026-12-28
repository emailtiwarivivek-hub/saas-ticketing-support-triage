"use server";

import { revalidatePath } from "next/cache";
import { answerQuestion } from "../../../core/confirm";

/** The link itself is the permission, so there is no session here. */
export async function answerAction(token: string, solved: boolean): Promise<void> {
  await answerQuestion(String(token), solved === true, new Date());
  revalidatePath("/resolved/[token]", "page");
}
