import { eq } from "drizzle-orm";
import { saveConnection } from "../../src/connectors/connections";
import { clock } from "../../src/connectors/shopify/api";
import { setMode } from "../../src/core/autonomy";
import { linkToken } from "../../src/core/links";
import { setPack } from "../../src/core/pack";
import { saveLimits, savePolicy } from "../../src/core/refund-policy";
import { ticketOrders } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { ecommerce } from "../../src/packs/ecommerce";
import { FakeShopify, SHOP } from "./fake-shopify";

/** Replaces fetch with an in-memory store. `before` can answer first, or throw as a broken network does; `after` runs when the store has already acted. */
export function fakeShopify() {
  const control: { before?: (query: string, token: string | null) => Response | undefined; after?: (query: string) => void; waited: number[] } = { waited: [] };
  const shopify = new FakeShopify();
  clock.wait = async (ms) => { control.waited.push(ms); };
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const url = new URL(address), raw = String(init.body ?? "");
    if (url.hostname !== SHOP) throw new Error(`Unexpected request to ${url.hostname}`);
    const early = control.before?.(raw, new Headers(init.headers).get("x-shopify-access-token"));
    if (early) return early;
    const answer = shopify.answer(url.pathname, raw);
    control.after?.(raw);
    return answer;
  });
  return Object.assign(shopify, { control });
}

export const connectShopify = (o: { orgId?: string; needsRefreshAt?: number } = {}) => saveConnection(o.orgId ?? "org_a", "user_1", {
  provider: "shopify", externalOrgId: SHOP, credentials: { accessToken: "SECRET-access", refreshToken: "SECRET-refresh", needsRefreshAt: o.needsRefreshAt ?? Date.now() + 3_600_000 },
  settings: { workspace: SHOP, teams: [], teamId: null },
});

/** A shop whose drafts are shown, with a 30-day policy and a limit of 50 EUR for one refund and 100 EUR for a day. */
export async function setUpShop(orgId = "org_a") {
  await connectShopify({ orgId });
  await withTenant(orgId, async (tx) => {
    await setPack(tx, orgId, "u1", "ecommerce");
    for (const { key } of ecommerce.ticketTypes) if (key !== "other") await setMode(tx, orgId, "u1", key, "approve");
    await savePolicy(tx, orgId, "u1", { windowDays: 30, conditions: "Unused, in its box.", excludedTags: ["final-sale"], returnShippingPaidBy: "customer" });
    await saveLimits(tx, orgId, "u1", { currency: "EUR", perRefund: "50", perDay: "100", maxOrderAgeDays: 60 });
  });
}
export const ordersOf = (ticketId: string, orgId = "org_a") => withTenant(orgId, (tx) => tx.select().from(ticketOrders).where(eq(ticketOrders.ticketId, ticketId)).orderBy(ticketOrders.createdAt));
/** The newest link we sent to the address on an order. */
export const orderToken = async (ticketId: string) => linkToken("order", (await ordersOf(ticketId)).at(-1)!.id);
