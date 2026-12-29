import { z } from "zod";
import type { ConnectionSettings } from "../../db/schema";
import { env } from "../../env";
import { readTokens, type Credentials } from "../credentials";
import { ServiceUnavailableError, WrongAccountError } from "../errors";
import { call } from "./api";
import { addWebhook, removeWebhook } from "./webhook";

// https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/, checked 2026-12-28

const SCOPES = "read:jira-work write:jira-work manage:jira-webhook offline_access";
export const jiraIsConfigured = () => Boolean(env.JIRA_CLIENT_ID);
const redirectUri = () => new URL("/api/oauth/jira/callback", env.APP_URL).href;

export const authorizeUrl = (state: string) => `${env.JIRA_AUTH_URL}/authorize?${new URLSearchParams({
  audience: "api.atlassian.com", client_id: env.JIRA_CLIENT_ID!, scope: SCOPES, redirect_uri: redirectUri(), state, response_type: "code", prompt: "consent" })}`;

/** Null when Atlassian refuses the code or refresh token, so someone must connect again. */
async function requestTokens(params: Record<string, string>): Promise<Credentials | null> {
  const response = await fetch(`${env.JIRA_AUTH_URL}/oauth/token`, {
    method: "POST", signal: AbortSignal.timeout(10_000), headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...params, client_id: env.JIRA_CLIENT_ID!, client_secret: env.JIRA_CLIENT_SECRET! }),
  }).catch(() => { throw new ServiceUnavailableError("network"); });
  if ([400, 401, 403].includes(response.status)) return null;
  if (!response.ok) throw new ServiceUnavailableError(String(response.status));
  return readTokens(await response.json());
}
export const refresh = (refreshToken: string) => requestTokens({ grant_type: "refresh_token", refresh_token: refreshToken });

export async function connect(code: string, site: string): Promise<{ externalOrgId: string; credentials: Credentials; settings: ConnectionSettings } | null> {
  const credentials = await requestTokens({ grant_type: "authorization_code", code, redirect_uri: redirectUri() });
  if (!credentials) return null;
  const token = credentials.accessToken;
  const response = await fetch(`${env.JIRA_API_URL}/oauth/token/accessible-resources`, { signal: AbortSignal.timeout(10_000), headers: { authorization: `Bearer ${token}`, accept: "application/json" } })
    .catch(() => { throw new ServiceUnavailableError("network"); });
  if (!response.ok) throw new ServiceUnavailableError(String(response.status));
  // People can allow several sites. Only the one they named counts.
  const cloudId = z.array(z.object({ id: z.string(), url: z.url() })).parse(await response.json()).find((r) => new URL(r.url).hostname === site)?.id;
  if (!cloudId) throw new WrongAccountError();
  const teams: { id: string; name: string }[] = [];
  for (let isLast = false; !isLast && teams.length < 500;) {
    const page = z.object({ isLast: z.boolean(), values: z.array(z.object({ id: z.string(), key: z.string(), name: z.string() })) })
      .safeParse(await call(cloudId, token, `/project/search?action=create&maxResults=50&startAt=${teams.length}`));
    if (!page.success) throw new ServiceUnavailableError("new token refused");
    teams.push(...page.data.values.map((p) => ({ id: p.id, name: `${p.name} (${p.key})` })));
    isLast = page.data.isLast || !page.data.values.length;
  }
  const settings = { workspace: site, cloudId, teams, teamId: teams.length === 1 ? teams[0].id : null };
  return { externalOrgId: site, credentials, settings: { ...settings, ...await addWebhook(token, settings) } };
}

/** Atlassian offers apps no way to give up their access, so this only stops the messages. */
export async function revoke(token: string, _site: string, settings: ConnectionSettings): Promise<void> {
  await removeWebhook(token, settings);
}
