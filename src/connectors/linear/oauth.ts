import { z } from "zod";
import { env } from "../../env";
import { ServiceUnavailableError } from "../errors";

// https://linear.app/developers/oauth-2-0-authentication, checked 2026-12-28

/** The least that allows creating issues and attaching our ticket count. `read` is always included. */
const SCOPES = "read,issues:create";
export const linearIsConfigured = () => Boolean(env.LINEAR_CLIENT_ID);
const redirectUri = () => new URL("/api/oauth/linear/callback", env.APP_URL).href;

/** `needsRefreshAt` is a little before the token really ends. */
export const credentialsSchema = z.object({ accessToken: z.string(), refreshToken: z.string(), needsRefreshAt: z.number() });
export type Credentials = z.infer<typeof credentialsSchema>;

export function authorizeUrl(state: string): string {
  const url = new URL("https://linear.app/oauth/authorize");
  url.search = new URLSearchParams({
    client_id: env.LINEAR_CLIENT_ID!, redirect_uri: redirectUri(), response_type: "code", scope: SCOPES, state,
    // Issues are created by the app, so they survive the person who connected it leaving. The prompt lets people pick a workspace.
    actor: "app", prompt: "consent",
  }).toString();
  return url.href;
}

/** Null when Linear refuses the code or refresh token, so someone must connect again. */
async function requestTokens(params: Record<string, string>): Promise<Credentials | null> {
  const response = await fetch(`${env.LINEAR_API_URL}/oauth/token`, {
    method: "POST", signal: AbortSignal.timeout(10_000),
    body: new URLSearchParams({ ...params, client_id: env.LINEAR_CLIENT_ID!, client_secret: env.LINEAR_CLIENT_SECRET! }),
  }).catch(() => { throw new ServiceUnavailableError("network"); });
  if (response.status === 400) return null;
  if (!response.ok) throw new ServiceUnavailableError(String(response.status));
  const t = z.object({ access_token: z.string(), refresh_token: z.string(), expires_in: z.number() }).parse(await response.json());
  return { accessToken: t.access_token, refreshToken: t.refresh_token, needsRefreshAt: Date.now() + (t.expires_in - 300) * 1000 };
}

export const exchangeCode = (code: string) => requestTokens({ grant_type: "authorization_code", code, redirect_uri: redirectUri() });
export const refresh = (refreshToken: string) => requestTokens({ grant_type: "refresh_token", refresh_token: refreshToken });

/** Best effort: we forget the token either way. */
export async function revoke(accessToken: string): Promise<void> {
  await fetch(`${env.LINEAR_API_URL}/oauth/revoke`, {
    method: "POST", signal: AbortSignal.timeout(10_000), body: new URLSearchParams({ token: accessToken, token_type_hint: "access_token" }),
  }).catch(() => {});
}
