import type { ConnectionSettings, Provider } from "../db/schema";
import type { Credentials } from "./credentials";
import * as jira from "./jira/oauth";
import * as linear from "./linear/oauth";
import * as shopify from "./shopify/oauth";
import * as zendesk from "./zendesk/oauth";

/** What connections.ts needs from each service. `account` is the connection's external_org_id. */
export type Service = {
  label: string;
  /** What still works, and what stops, while our access is lost. */
  lost: string;
  /** Null when the service refuses the refresh token, so someone must connect again. */
  refresh(refreshToken: string, account: string): Promise<Credentials | null>;
  /** Best effort: we forget the credentials either way. */
  revoke(accessToken: string, account: string, settings: ConnectionSettings): Promise<void>;
};

export const SERVICES: Partial<Record<Provider, Service>> = {
  linear: { label: "Linear", lost: "Tickets still work, but issues are not created or updated", refresh: linear.refresh, revoke: linear.revoke },
  jira: { label: "Jira", lost: "Tickets still work, but issues are not created or updated", refresh: jira.refresh, revoke: jira.revoke },
  zendesk: { label: "Zendesk", lost: "Its tickets are not updated here, and replies to them are not sent", refresh: zendesk.refresh, revoke: zendesk.revoke },
  shopify: { label: "Shopify", lost: "Orders cannot be looked up, and refunds and returns do not work", refresh: shopify.refresh, revoke: shopify.revoke },
};

export function serviceFor(provider: Provider): Service {
  const service = SERVICES[provider];
  if (!service) throw new Error(`${provider} is not available`);
  return service;
}
