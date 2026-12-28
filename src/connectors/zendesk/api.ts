import { ConflictError } from "../../core/errors";
import { env } from "../../env";
import { ServiceRejectedError, ServiceUnavailableError } from "../errors";

// https://developer.zendesk.com/api-reference/introduction/rate-limits/, checked 2026-12-28

export const baseUrl = (subdomain: string) => env.ZENDESK_API_URL.replace("{subdomain}", subdomain);

/** "acme" from what people type or paste. Null for anything else, so requests can only ever go to Zendesk. */
export function readSubdomain(typed: string): string | null {
  const name = typed.trim().toLowerCase().replace(/^https:\/\//, "").replace(/\.zendesk\.com(\/.*)?$/, "");
  return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(name) ? name : null;
}

/** Zendesk asks this of every app in its marketplace. */
const marketplace = (): Record<string, string> => ({
  ...(env.ZENDESK_MARKETPLACE_NAME && { "X-Zendesk-Marketplace-Name": env.ZENDESK_MARKETPLACE_NAME }),
  ...(env.ZENDESK_MARKETPLACE_ORG_ID && { "X-Zendesk-Marketplace-Organization-Id": env.ZENDESK_MARKETPLACE_ORG_ID }),
  ...(env.ZENDESK_MARKETPLACE_APP_ID && { "X-Zendesk-Marketplace-App-Id": env.ZENDESK_MARKETPLACE_APP_ID }),
});

/** Replaced in tests, so that they do not have to wait. */
export const clock = { wait: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)) };
const MAX_WAIT_MS = 60_000, MAX_WAITS = 3;

// What each account had left when it last answered. Every process learns this for itself.
const allowance = new Map<string, { limit: number; left: number; resetsAt: number }>();

async function leaveHalf(subdomain: string): Promise<void> {
  const now = allowance.get(subdomain);
  if (now && now.left <= now.limit / 2 && now.resetsAt > Date.now()) await clock.wait(Math.min(now.resetsAt - Date.now(), MAX_WAIT_MS));
  else if (now) now.left--;
}

function remember(subdomain: string, headers: Headers): void {
  const [limit, left, reset] = ["ratelimit-limit", "ratelimit-remaining", "ratelimit-reset"].map((h) => Number(headers.get(h) ?? NaN));
  if ([limit, left, reset].every(Number.isFinite)) allowance.set(subdomain, { limit, left, resetsAt: Date.now() + reset * 1000 });
}

export type Call = { method?: "GET" | "POST" | "PUT" | "DELETE"; body?: object; background?: boolean };
/** One request. Null for something that does not exist. "unauthorized" instead of an error, so callers can renew the token. */
export async function call(subdomain: string, token: string | null, path: string, { method = "GET", body, background }: Call = {}): Promise<unknown | "unauthorized" | null> {
  for (let waits = 0; ; waits++) {
    if (background) await leaveHalf(subdomain);
    const response = await fetch(`${baseUrl(subdomain)}${path}`, {
      method, signal: AbortSignal.timeout(15_000), redirect: "error", body: body && JSON.stringify(body),
      headers: { ...marketplace(), ...(body && { "content-type": "application/json" }), ...(token && { authorization: `Bearer ${token}` }) },
    }).catch(() => { throw new ServiceUnavailableError("network"); });
    remember(subdomain, response.headers);
    if (response.status === 401) return "unauthorized";
    if (response.status === 404) return null;
    if (response.status === 409) throw new ConflictError();
    if (response.status === 429 && waits < MAX_WAITS) {
      const seconds = Number(response.headers.get("retry-after"));
      if (seconds * 1000 <= MAX_WAIT_MS) { await clock.wait((seconds || 1) * 1000); continue; }
    }
    if (response.status === 429 || response.status >= 500) throw new ServiceUnavailableError(String(response.status));
    // Only the status: the text could quote the ticket.
    if (!response.ok) throw new ServiceRejectedError(String(response.status));
    if (response.status === 204) return {};
    return response.json().catch(() => { throw new ServiceUnavailableError("not json"); });
  }
}
