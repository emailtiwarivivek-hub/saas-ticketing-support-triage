import { z } from "zod";
import { env } from "../../env";
import { ProtectedDataError, ServiceRejectedError, ServiceUnavailableError } from "../errors";

// https://shopify.dev/docs/api/usage/limits and .../usage/versioning, checked 2026-12-28

/** Each version works for a year. See "Shopify" in docs/runbook.md before changing it. */
export const API_VERSION = "2026-10";
export const baseUrl = (shop: string) => env.SHOPIFY_API_URL.replace("{shop}", shop);

/** Shopify's own pattern. Our secret goes to this address, so nothing else may pass. */
export const isShop = (s: string) => /^[a-zA-Z0-9][a-zA-Z0-9-]*\.myshopify\.com$/.test(s);
/** "acme.myshopify.com" from what people type or paste. Null for anything else. */
export function readShop(typed: string): string | null {
  const name = typed.trim().toLowerCase().replace(/^https:\/\//, "").replace(/\/.*$/, "");
  const shop = name.includes(".") ? name : `${name}.myshopify.com`;
  return isShop(shop) ? shop : null;
}

/** Replaced in tests, so that they do not have to wait. */
export const clock = { wait: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)) };
const MAX_WAITS = 4, MAX_WAIT_MS = 20_000;

const costs = z.object({ requestedQueryCost: z.number(), throttleStatus: z.object({ maximumAvailable: z.number(), currentlyAvailable: z.number(), restoreRate: z.number().positive() }) });
// What each shop had left when it last answered. Every process learns this for itself.
const budgets = new Map<string, { left: number; max: number; rate: number; at: number }>();

/** Slows down before the shop refuses, so that its other apps are not blocked by us. */
async function leaveSome(shop: string): Promise<void> {
  const b = budgets.get(shop);
  if (!b) return;
  const left = Math.min(b.max, b.left + ((Date.now() - b.at) / 1000) * b.rate), missing = b.max / 4 - left;
  if (missing > 0) await clock.wait(Math.min((missing / b.rate) * 1000, MAX_WAIT_MS));
}

type Answer = { data?: unknown; errors?: { message?: string; extensions?: { code?: string } }[]; extensions?: { cost?: unknown } };

/** One request. "unauthorized" instead of an error, so callers can renew the token. */
export async function request<T>(shop: string, token: string, query: string, variables: object, schema: z.ZodType<T>): Promise<T | "unauthorized"> {
  for (let waits = 0; ; waits++) {
    await leaveSome(shop);
    const response = await fetch(`${baseUrl(shop)}/admin/api/${API_VERSION}/graphql.json`, {
      method: "POST", signal: AbortSignal.timeout(15_000), redirect: "error",
      headers: { "content-type": "application/json", "x-shopify-access-token": token }, body: JSON.stringify({ query, variables }),
    }).catch(() => { throw new ServiceUnavailableError("network"); });
    if (response.status === 401) return "unauthorized";
    const again = waits < MAX_WAITS;
    if (response.status === 429 && again) { await clock.wait(1000); continue; }
    if (response.status === 429 || response.status >= 500) throw new ServiceUnavailableError(String(response.status));
    if (!response.ok) throw new ServiceRejectedError(String(response.status), "Shopify refused the request. The store may be closed or paused.");
    const body = await response.json().catch(() => { throw new ServiceUnavailableError("not json"); }) as Answer;
    const cost = costs.safeParse(body.extensions?.cost).data;
    if (cost) budgets.set(shop, { left: cost.throttleStatus.currentlyAvailable, max: cost.throttleStatus.maximumAvailable, rate: cost.throttleStatus.restoreRate, at: Date.now() });
    if (body.errors?.length) {
      const codes = body.errors.map((e) => e.extensions?.code);
      if (codes.includes("THROTTLED")) {
        if (!again) throw new ServiceUnavailableError("THROTTLED");
        const seconds = cost ? (cost.requestedQueryCost - cost.throttleStatus.currentlyAvailable) / cost.throttleStatus.restoreRate : 1;
        await clock.wait(Math.min(Math.max(seconds, 1) * 1000, MAX_WAIT_MS));
        continue;
      }
      // Without approval Shopify answers with empty customer details, which must not look like a missing customer.
      if (body.errors.some((e) => /not approved to (access|use)/i.test(e.message ?? ""))) throw new ProtectedDataError();
      if (codes.includes("ACCESS_DENIED")) throw new ServiceRejectedError("ACCESS_DENIED", "We may not do this in Shopify. Connect the store again to allow it.");
      if (codes.some((c) => c === "INTERNAL_SERVER_ERROR" || c?.includes("CONCURRENT"))) throw new ServiceUnavailableError(codes.find(Boolean));
      // The message could quote the order, so only the code is kept.
      throw new ServiceRejectedError(codes.find(Boolean) ?? "unknown");
    }
    return schema.parse(body.data);
  }
}
