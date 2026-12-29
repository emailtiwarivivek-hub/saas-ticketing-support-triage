import { createHmac, randomUUID } from "node:crypto";
import { and, count, eq, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { findOrgBySlug } from "../../auth/orgs";
import { formSubmissions } from "../../db/schema";
import { withTenant } from "../../db/tenant";
import { env } from "../../env";
import { cleanJson, storeInbound } from "../email/store";

const PER_ADDRESS = 5, PER_IP = 20, HOUR = 3_600_000;

const schema = z.object({
  name: z.string().trim().max(200),
  email: z.email("Enter a valid email address.").trim().max(320).toLowerCase(),
  subject: z.string().trim().min(1, "Enter a subject.").max(500),
  message: z.string().trim().min(1, "Write a message.").max(50_000, "This message is too long."),
  // Hidden from people, so only a program fills it in.
  website: z.string().max(0),
});
export const hash = (value: string) => createHmac("sha256", env.BETTER_AUTH_SECRET).update(value).digest("hex");

/** Turns a public form into the same stored message an email becomes. The answer never tells whether an address is known. */
export async function submitForm(slug: string, input: unknown, ip: string, now: Date, signedIn = false): Promise<{ error?: string }> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { error: issue.path[0] === "website" ? "Your message could not be sent." : issue.message };
  }
  const { name, email, subject, message } = parsed.data;
  const org = await findOrgBySlug(slug);
  if (!org) return { error: "This form is no longer in use." };
  const emailHash = hash(email), ipHash = hash(ip);

  return withTenant(org.id, async (tx) => {
    // One at a time per organisation, so parallel requests cannot slip past the limit.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`form:${org.id}`}))`);
    const mine = eq(formSubmissions.orgId, org.id);
    await tx.delete(formSubmissions).where(and(mine, lt(formSubmissions.createdAt, new Date(now.getTime() - HOUR))));
    const used = async (match: ReturnType<typeof eq>) =>
      (await tx.select({ n: count() }).from(formSubmissions).where(and(mine, match)))[0].n;
    if (await used(eq(formSubmissions.emailHash, emailHash)) >= PER_ADDRESS || await used(eq(formSubmissions.ipHash, ipHash)) >= PER_IP)
      return { error: "Too many messages were sent. Try again in an hour." };
    await tx.insert(formSubmissions).values({ orgId: org.id, emailHash, ipHash, createdAt: now });
    const id = `form-${randomUUID()}`;
    await storeInbound(tx, org.id, id, cleanJson({
      OriginalRecipient: `${org.slug}@${env.INBOUND_DOMAIN}`, MessageID: id,
      FromFull: { Email: email, Name: name }, Subject: subject, TextBody: message }), signedIn);
    return {};
  });
}
