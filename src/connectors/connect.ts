import type { ConnectionSettings, Provider } from "../db/schema";
import type { Credentials } from "./credentials";
import { readSite } from "./jira/api";
import * as jira from "./jira/oauth";
import { readWorkspace } from "./linear/client";
import { withTenant } from "../db/tenant";
import { enqueue } from "../worker/queue";
import * as linear from "./linear/oauth";
import { readShop } from "./shopify/api";
import * as shopify from "./shopify/oauth";
import { readSubdomain } from "./zendesk/api";
import * as zendesk from "./zendesk/oauth";

type Connected = { externalOrgId: string; credentials: Credentials; settings: ConnectionSettings };
/** How an admin connects a service. */
export type Connector = {
  provider: Provider;
  about: string;
  /** What stops when it is disconnected. */
  without: string;
  /** Whether whoever runs this server has set it up. */
  configured(): boolean;
  /** For services where each customer has their own address. `read` gives null for anything that is not one. */
  account?: { label: string; example: string; read(typed: string): string | null };
  authorizeUrl(state: string, account: string): string;
  /** `answer` is what the service sent back with the visitor. Null when it is not valid any more. */
  connect(answer: URLSearchParams, account: string): Promise<Connected | null>;
  /** Runs once the connection is saved. */
  start?(orgId: string, connectionId: string): Promise<void>;
};

export const CONNECTORS: Connector[] = [
  {
    provider: "linear",
    about: "Link bug reports to one engineering issue, and tell every affected customer when it is fixed.",
    without: "Tickets keep their links to issues, but customers will not be listed when an issue is fixed.",
    configured: linear.linearIsConfigured,
    authorizeUrl: linear.authorizeUrl,
    async connect(answer) {
      const credentials = await linear.exchangeCode(answer.get("code")!);
      return credentials && { credentials, ...await readWorkspace(credentials.accessToken) };
    },
  },
  {
    provider: "jira",
    about: "The same with Jira Cloud. If Linear is connected too, new issues go to Linear.",
    without: "Tickets keep their links to issues, but customers will not be listed when an issue is fixed.",
    configured: jira.jiraIsConfigured,
    account: { label: "Your Jira address", example: "acme.atlassian.net", read: readSite },
    authorizeUrl: jira.authorizeUrl,
    connect: (answer, site) => jira.connect(answer.get("code")!, site),
  },
  {
    provider: "zendesk",
    about: "Keep working in Zendesk. Its tickets are sorted and answered here too: suggested replies appear there as private notes, and approved ones are sent by Zendesk. Tickets of the last 90 days are copied first. An admin of your Zendesk must connect it.",
    without: "Copied tickets stay here, but are not updated any more. Replies to them cannot be sent.",
    configured: zendesk.zendeskIsConfigured,
    account: { label: "Your Zendesk address", example: "acme.zendesk.com", read: readSubdomain },
    authorizeUrl: zendesk.authorizeUrl,
    connect: (answer, subdomain) => zendesk.connect(answer.get("code")!, subdomain),
    start: (orgId) => withTenant(orgId, (tx) => enqueue(tx, "reconcile", { orgId })),
  },
  {
    provider: "shopify",
    about: "For online shops. Answers use live orders, shared only with the shopper who placed them. Refunds and returns are suggested, and happen only after a teammate approves each one.",
    without: "Orders cannot be looked up any more, and open suggestions for refunds and returns will not work. Our app is removed from your store.",
    configured: shopify.shopifyIsConfigured,
    account: { label: "Your store’s address", example: "acme.myshopify.com", read: readShop },
    authorizeUrl: shopify.authorizeUrl,
    connect: shopify.connect,
  },
];

export const connectorFor = (provider: string): Connector | undefined => CONNECTORS.find((c) => c.provider === provider);
