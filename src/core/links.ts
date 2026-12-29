import { createHmac } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { confirmations } from "../db/schema";
import type { Tx } from "../db/tenant";
import { env } from "../env";
import { withQuestionLink } from "./resolution";

/** Made from a secret rather than stored, so that sending again uses the same link and no table holds it. */
export const linkToken = (purpose: "confirm" | "approve" | "order", id: string) =>
  createHmac("sha256", env.BETTER_AUTH_SECRET).update(`${purpose}:${id}`).digest("hex");

/** Adds a message's private link at the last moment, so that teammates never see it. */
export async function withLink(tx: Tx, orgId: string, messageId: string, text: string): Promise<string> {
  const [ask] = await tx.select({ id: confirmations.id }).from(confirmations)
    .where(and(eq(confirmations.orgId, orgId), eq(confirmations.requestMessageId, messageId)));
  return ask ? `${text}\n\n${new URL(`/confirm/${linkToken("confirm", ask.id)}`, env.APP_URL).href}` : withQuestionLink(tx, orgId, messageId, text);
}
