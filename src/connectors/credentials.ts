import { z } from "zod";

/** `needsRefreshAt` is a little before the token really ends. `webhookSecret` is for services that give each connection its own. */
export const credentialsSchema = z.object({
  accessToken: z.string(), refreshToken: z.string(), needsRefreshAt: z.number(), webhookSecret: z.string().optional(),
});
export type Credentials = z.infer<typeof credentialsSchema>;

const answer = z.object({ access_token: z.string(), refresh_token: z.string(), expires_in: z.number() });
/** Reads the usual OAuth answer. */
export function readTokens(body: unknown): Credentials {
  const t = answer.parse(body);
  // Five minutes early, or halfway for tokens that last less than ten.
  return { accessToken: t.access_token, refreshToken: t.refresh_token, needsRefreshAt: Date.now() + Math.max(t.expires_in - 300, t.expires_in / 2) * 1000 };
}
