import { env } from "../../env";
import { ServiceRejectedError, ServiceUnavailableError } from "../errors";

/** "acme.atlassian.net" from what people type or paste. */
export function readSite(typed: string): string | null {
  const host = typed.trim().toLowerCase().replace(/^https:\/\//, "").replace(/\/.*$/, "");
  const name = host.replace(/\.atlassian\.net$/, "");
  return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(name) ? `${name}.atlassian.net` : null;
}

/** Which fields Jira refused. Their names come from Jira's settings, never from a ticket. */
export class JiraFieldsError extends ServiceRejectedError {
  constructor(readonly fields: string[]) { super("400"); this.name = "JiraFieldsError"; }
}

type Call = { method?: "GET" | "POST" | "PUT" | "DELETE"; body?: object };
/** One request. Null for something that does not exist. "unauthorized" instead of an error, so callers can renew the token. */
export async function call(cloudId: string, token: string, path: string, { method = "GET", body }: Call = {}): Promise<unknown | "unauthorized" | null> {
  const response = await fetch(`${env.JIRA_API_URL}/ex/jira/${encodeURIComponent(cloudId)}/rest/api/3${path}`, {
    method, signal: AbortSignal.timeout(15_000), redirect: "error", body: body && JSON.stringify(body),
    headers: { accept: "application/json", authorization: `Bearer ${token}`, ...(body && { "content-type": "application/json" }) },
  }).catch(() => { throw new ServiceUnavailableError("network"); });
  if (response.status === 401) return "unauthorized";
  if (response.status === 404) return null;
  if (response.status === 429 || response.status >= 500) throw new ServiceUnavailableError(String(response.status));
  if (response.status === 400) {
    const refused = await response.json().catch(() => null) as { errors?: Record<string, unknown> } | null;
    throw new JiraFieldsError(Object.keys(refused?.errors ?? {}));
  }
  if (!response.ok) throw new ServiceRejectedError(String(response.status));
  const text = await response.text();
  if (!text) return {};
  try { return JSON.parse(text); } catch { throw new ServiceUnavailableError("not json"); }
}
