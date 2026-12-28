import { z } from "zod";
import type { ConnectionSettings } from "../../db/schema";
import { env } from "../../env";
import { readTokens, type Credentials } from "../credentials";
import { NotAdminError, ServiceRejectedError, ServiceUnavailableError } from "../errors";
import { baseUrl, call } from "./api";

// https://developer.zendesk.com/api-reference/ticketing/oauth/grant_type_tokens/, checked 2026-12-28

// Reading everything, because the list of changed tickets has no smaller scope that is documented to cover it.
const SCOPES = "read tickets:write webhooks:write";
const EVENTS = ["ticket.created", "ticket.comment_added", "ticket.status_changed", "ticket.subject_changed", "ticket.merged", "ticket.soft_deleted", "ticket.permanently_deleted"];
export const zendeskIsConfigured = () => Boolean(env.ZENDESK_CLIENT_ID);
const redirectUri = () => new URL("/api/oauth/zendesk/callback", env.APP_URL).href;
const webhookUrl = (subdomain: string) => new URL(`/api/webhooks/zendesk/${subdomain}`, env.APP_URL).href;

export function authorizeUrl(state: string, subdomain: string): string {
  const query = new URLSearchParams({ response_type: "code", client_id: env.ZENDESK_CLIENT_ID!, redirect_uri: redirectUri(), scope: SCOPES, state });
  return `${baseUrl(subdomain)}/oauth/authorizations/new?${query}`;
}

/** Null when Zendesk refuses the code or refresh token, so someone must connect again. */
async function requestTokens(subdomain: string, params: Record<string, string>): Promise<Credentials | null> {
  try {
    const answer = await call(subdomain, null, "/oauth/tokens", { method: "POST", body: {
      ...params, client_id: env.ZENDESK_CLIENT_ID!, client_secret: env.ZENDESK_CLIENT_SECRET!, scope: SCOPES, expires_in: 7200, refresh_token_expires_in: 90 * 86_400 } });
    return answer === "unauthorized" || answer === null ? null : readTokens(answer);
  } catch (e) {
    if (e instanceof ServiceRejectedError) return null;
    throw e;
  }
}

export const refresh = (refreshToken: string, subdomain: string) => requestTokens(subdomain, { grant_type: "refresh_token", refresh_token: refreshToken });

export async function connect(code: string, subdomain: string): Promise<{ externalOrgId: string; credentials: Credentials; settings: ConnectionSettings } | null> {
  const credentials = await requestTokens(subdomain, { grant_type: "authorization_code", code, redirect_uri: redirectUri() });
  if (!credentials) return null;
  const me = z.object({ user: z.object({ role: z.string() }) }).safeParse(await call(subdomain, credentials.accessToken, "/api/v2/users/me.json"));
  if (!me.success) throw new ServiceUnavailableError("new token refused");
  // Only admins may list changed tickets and add webhooks.
  if (me.data.user.role !== "admin") throw new NotAdminError();
  const webhook = await addWebhook(credentials.accessToken, subdomain);
  return {
    externalOrgId: subdomain, credentials: { ...credentials, webhookSecret: webhook?.secret },
    settings: { workspace: `${subdomain}.zendesk.com`, teams: [], teamId: null, webhookId: webhook?.id, startedAt: new Date(Math.floor(Date.now() / 1000) * 1000).toISOString() },
  };
}

/** Null when Zendesk refuses, for example because the account has too many. Changes are then found by the regular check. */
async function addWebhook(token: string, subdomain: string): Promise<{ id: string; secret: string } | null> {
  const endpoint = webhookUrl(subdomain);
  try {
    // From an earlier connection that could not clean up.
    const old = z.object({ webhooks: z.array(z.object({ id: z.string(), endpoint: z.string() })) }).safeParse(await call(subdomain, token, "/api/v2/webhooks?page[size]=100"));
    for (const w of old.data?.webhooks ?? []) if (w.endpoint === endpoint) await removeWebhook(token, subdomain, w.id);
    const made = z.object({ webhook: z.object({ id: z.string() }) }).parse(await call(subdomain, token, "/api/v2/webhooks", { method: "POST", body: { webhook: {
      name: "Support desk", endpoint, http_method: "POST", request_format: "json", status: "active", subscriptions: EVENTS.map((e) => `zen:event-type:${e}`) } } }));
    const { signing_secret } = z.object({ signing_secret: z.object({ secret: z.string() }) }).parse(await call(subdomain, token, `/api/v2/webhooks/${made.webhook.id}/signing_secret`));
    return { id: made.webhook.id, secret: signing_secret.secret };
  } catch (e) {
    console.error("zendesk webhook not added", { error: e instanceof Error ? e.name : "unknown" });
    return null;
  }
}

const removeWebhook = (token: string, subdomain: string, id: string) => call(subdomain, token, `/api/v2/webhooks/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => {});

/** Best effort: we forget the token either way. */
export async function revoke(token: string, subdomain: string, { webhookId }: ConnectionSettings): Promise<void> {
  if (webhookId) await removeWebhook(token, subdomain, webhookId);
  await call(subdomain, token, "/api/v2/oauth/tokens/current.json", { method: "DELETE" }).catch(() => {});
}
