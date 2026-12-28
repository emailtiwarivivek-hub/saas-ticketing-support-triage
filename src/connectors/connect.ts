import type { ConnectionSettings, Provider } from "../db/schema";
import type { Credentials } from "./credentials";
import { readWorkspace } from "./linear/client";
import * as linear from "./linear/oauth";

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
];

export const connectorFor = (provider: string): Connector | undefined => CONNECTORS.find((c) => c.provider === provider);
