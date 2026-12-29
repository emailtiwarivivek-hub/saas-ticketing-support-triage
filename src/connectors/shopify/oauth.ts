import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { ConnectionSettings } from "../../db/schema";
import { env } from "../../env";
import { readTokens, type Credentials } from "../credentials";
import { ProtectedDataError, ServiceRejectedError, ServiceUnavailableError, WrongAccountError } from "../errors";
import { baseUrl, isShop, request } from "./api";

// https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/authorization-code-grant, checked 2026-12-28

// Products only for their tags, which decide what may not come back. Refunds need write_orders.
const SCOPES = "read_orders,write_orders,read_products,read_returns,write_returns";
export const shopifyIsConfigured = () => Boolean(env.SHOPIFY_CLIENT_ID);

export function authorizeUrl(state: string, shop: string): string {
  const query = new URLSearchParams({ client_id: env.SHOPIFY_CLIENT_ID!, scope: SCOPES, redirect_uri: new URL("/api/oauth/shopify/callback", env.APP_URL).href, state });
  return `${baseUrl(shop)}/admin/oauth/authorize?${query}`;
}

/** Whether Shopify really sent the visitor here with this answer. */
export function isSigned(answer: URLSearchParams): boolean {
  const given = answer.get("hmac") ?? "", rest = [...answer].filter(([k]) => k !== "hmac").sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const expected = createHmac("sha256", env.SHOPIFY_CLIENT_SECRET!).update(rest.map(([k, v]) => `${k}=${v}`).join("&")).digest("hex");
  return given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

/** Null when Shopify refuses the code or refresh token, so someone must connect again. */
async function requestTokens(shop: string, params: Record<string, string>): Promise<Credentials | null> {
  const response = await fetch(`${baseUrl(shop)}/admin/oauth/access_token`, {
    method: "POST", signal: AbortSignal.timeout(10_000), redirect: "error", headers: { accept: "application/json" },
    body: new URLSearchParams({ client_id: env.SHOPIFY_CLIENT_ID!, client_secret: env.SHOPIFY_CLIENT_SECRET!, ...params }),
  }).catch(() => { throw new ServiceUnavailableError("network"); });
  if (response.status === 429 || response.status >= 500) throw new ServiceUnavailableError(String(response.status));
  if (!response.ok) return null;
  return readTokens(await response.json().catch(() => { throw new ServiceUnavailableError("not json"); }));
}

export const refresh = (refreshToken: string, shop: string) => requestTokens(shop, { grant_type: "refresh_token", refresh_token: refreshToken });

export async function connect(answer: URLSearchParams, shop: string): Promise<{ externalOrgId: string; credentials: Credentials; settings: ConnectionSettings } | null> {
  const from = answer.get("shop") ?? "";
  if (!isShop(from) || !isSigned(answer)) return null;
  if (from.toLowerCase() !== shop) throw new WrongAccountError();
  const credentials = await requestTokens(shop, { code: answer.get("code")!, expiring: "1" });
  if (!credentials) return null;
  const ask = <T>(query: string, variables: object, schema: z.ZodType<T>) => request(shop, credentials.accessToken, query, variables, schema);
  let needsDataApproval = false;
  try {
    if (await ask("{ orders(first: 1) { nodes { id email } } }", {}, z.unknown()) === "unauthorized") throw new ServiceUnavailableError("new token refused");
  } catch (e) {
    if (!(e instanceof ProtectedDataError)) throw e;
    needsDataApproval = true;
  }
  // The privacy webhooks are set up once for the whole app, as Shopify requires. See docs/runbook.md.
  await ask(`mutation($uri: String!) { webhookSubscriptionCreate(topic: APP_UNINSTALLED, webhookSubscription: { uri: $uri }) { userErrors { message } } }`,
    { uri: new URL("/api/webhooks/shopify", env.APP_URL).href }, z.unknown())
    // Without it, we notice at the next request that our access is gone.
    .catch((e) => { if (e instanceof ServiceRejectedError) console.error("shopify webhook not added", { error: e.name }); else throw e; });
  return { externalOrgId: shop, credentials, settings: { workspace: shop, teams: [], teamId: null, needsDataApproval } };
}

/** Best effort: we forget the token either way. Shopify then removes our webhook too. */
export async function revoke(token: string, shop: string): Promise<void> {
  await request(shop, token, "mutation { appUninstall { userErrors { message } } }", {}, z.unknown()).catch(() => {});
}
