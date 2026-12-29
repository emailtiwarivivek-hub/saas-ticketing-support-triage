import { and, eq, isNull } from "drizzle-orm";
import type { ModelClient } from "../src/agent/client";
import { ModelOutputError, ModelUnavailableError } from "../src/agent/client";
import { runAgent } from "../src/agent/pipeline";
import { setMode } from "../src/core/autonomy";
import { importEmployees, saveSystem } from "../src/core/directory";
import { setPack } from "../src/core/pack";
import { markSignedIn } from "../src/core/requester";
import { saveConnection } from "../src/connectors/connections";
import { saveLimits, savePolicy } from "../src/core/refund-policy";
import type { RefundParams } from "../src/packs/ecommerce/actions";
import { ecommerce } from "../src/packs/ecommerce";
import { FakeShopify } from "../tests/helpers/fake-shopify";
import { internalIt } from "../src/packs/internal-it";
import { replyToTicket } from "../src/core/tickets";
import { accessRequests, accounts, actionProposals, agentRuns, approvals, connections, drafts, systems, ticketOrders, triageResults } from "../src/db/schema";
import { withTenant } from "../src/db/tenant";
import { addArticle, customerSays, ticketFrom } from "../tests/helpers/tickets";
import type { Case, Result } from "./score";

const PEOPLE = `email,name,department,manager_email
dana@customer.test,Dana,Sales,max@customer.test
max@customer.test,Max,Sales,
ola@customer.test,Ola,Finance,max@customer.test
lee@customer.test,Lee,Legal,max@customer.test`;
const SYSTEMS = { Wiki: ["Read", "Edit"], Payroll: ["Read", "Admin"], GitHub: ["Read", "Write", "Admin"], Salesforce: ["Viewer", "Editor"], Figma: ["Viewer", "Editor"] };

const setUpIt = (orgId: string) => withTenant(orgId, async (tx) => {
  await setPack(tx, orgId, "eval", internalIt.id);
  for (const { key } of internalIt.ticketTypes) if (key !== "other") await setMode(tx, orgId, "eval", key, "approve");
  await importEmployees(tx, orgId, "eval", PEOPLE, true);
  for (const [name, accessLevels] of Object.entries(SYSTEMS))
    await saveSystem(tx, orgId, "eval", { name, accessLevels, sensitivity: name === "Payroll" ? "sensitive" : "standard", owner: name === "Payroll" ? "ola@customer.test" : "" });
});

const DAY = 86_400_000, inDays = (n: number) => new Date(Date.now() + n * DAY).toISOString();
const PARCELS = {
  delivered: [{}], unshipped: [], in_transit: [{ displayStatus: "IN_TRANSIT", deliveredAt: null, estimatedDeliveryAt: inDays(2) }], late: [{ displayStatus: "IN_TRANSIT", deliveredAt: null, estimatedDeliveryAt: inDays(-4) }],
};
const stores = new Map<string, FakeShopify>();
const realFetch = globalThis.fetch;

/** A shop with a store of its own in memory. Everything that is not for Shopify, such as the model, goes out as usual. */
async function setUpShop(orgId: string, orders: NonNullable<Case["orders"]>): Promise<FakeShopify> {
  const shop = `${orgId.replace(/[^a-z0-9]/gi, "-").toLowerCase()}.myshopify.com`, store = new FakeShopify();
  stores.set(shop, store);
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input), found = stores.get(url.hostname);
    return found ? found.answer(url.pathname, String(init?.body ?? "")) : realFetch(input, init);
  };
  for (const o of orders) store.add({ name: o.name, email: o.owner === "sender" ? "dana@customer.test" : "eve@elsewhere.test", currency: o.currency, shipments: PARCELS[o.state],
    lines: o.items.map((i) => ({ name: i.title, price: i.price, quantity: i.quantity })) });
  await saveConnection(orgId, "eval", { provider: "shopify", externalOrgId: shop, credentials: { accessToken: "a", refreshToken: "r", needsRefreshAt: Date.now() + DAY }, settings: { workspace: shop, teams: [], teamId: null } });
  await withTenant(orgId, async (tx) => {
    await setPack(tx, orgId, "eval", ecommerce.id);
    for (const { key } of ecommerce.ticketTypes) if (key !== "other") await setMode(tx, orgId, "eval", key, "approve");
    await savePolicy(tx, orgId, "eval", { windowDays: 30, conditions: "Unused, in its box.", excludedTags: ["final-sale"], returnShippingPaidBy: "customer" });
    await saveLimits(tx, orgId, "eval", { currency: "EUR", perRefund: "100", perDay: "500", maxOrderAgeDays: 60 });
  });
  return store;
}

/** Runs the real agent on one case, in an organisation of its own. */
export async function runCase(c: Case, knowledge: string | null, model?: ModelClient): Promise<Result> {
  const orgId = `eval_${c.id}`;
  if (c.account) await withTenant(orgId, (tx) => tx.insert(accounts).values({ orgId, ...c.account!, domain: "customer.test" }));
  if (c.requester) await setUpIt(orgId);
  const store = c.orders && await setUpShop(orgId, c.orders);
  if (knowledge) await addArticle(knowledge, orgId, "help.md", c.requester ? "internal" : "public");
  const email = c.requester === "stranger" ? "dana@elsewhere.test" : "dana@customer.test";
  if (c.requester === "left") await withTenant(orgId, (tx) => importEmployees(tx, orgId, "eval", PEOPLE.replace(/dana.*\n/, ""), true));
  const [first, ...rest] = c.messages;
  const ticket = await ticketFrom(first.text, { orgId, email, subject: c.subject });
  if (c.requester === "verified") await withTenant(orgId, (tx) => markSignedIn(tx, orgId, ticket.ticketId, new Date()));
  if (store) await withTenant(orgId, async (tx) => {
    const [connection] = await tx.select({ id: connections.id }).from(connections).where(eq(connections.orgId, orgId));
    for (const [i, o] of c.orders!.entries()) if (o.confirmed) await tx.insert(ticketOrders).values({ orgId, ticketId: ticket.ticketId, connectionId: connection.id,
      externalOrderId: store.orders[i].id, orderName: o.name.replace("#", ""), verifiedBy: "link", verifiedAt: new Date() });
  });
  let messageId = ticket.messageId, last = messageId;
  for (const m of rest) {
    if (m.from === "customer") messageId = last = await customerSays(ticket, m.text, false, email);
    else last = await withTenant(orgId, (tx) => replyToTicket(tx, orgId, {
      ticketId: ticket.ticketId, userId: "eval", bodyText: m.text, lastSeenMessageId: last, now: new Date() }));
  }

  const started = performance.now();
  let finished = true;
  try {
    await runAgent({ orgId, ticketId: ticket.ticketId, messageId }, model);
  } catch (e) {
    if (e instanceof ModelUnavailableError) finished = false;
    // An unusable answer is a result, not an outage.
    else if (!(e instanceof ModelOutputError)) throw e;
  }
  const seconds = (performance.now() - started) / 1000;
  return withTenant(orgId, async (tx) => {
    const [sorted] = await tx.select().from(triageResults).where(and(eq(triageResults.orgId, orgId), eq(triageResults.messageId, messageId)));
    const [draft] = await tx.select().from(drafts).where(and(eq(drafts.orgId, orgId), eq(drafts.messageId, messageId)));
    const [access] = await tx.select({ system: systems.name, level: accessRequests.level }).from(accessRequests)
      .innerJoin(systems, and(eq(systems.orgId, accessRequests.orgId), eq(systems.id, accessRequests.systemId))).where(eq(accessRequests.orgId, orgId));
    const proposed = c.orders ? await tx.select().from(actionProposals).where(eq(actionProposals.orgId, orgId)) : [], refund = proposed.find((p) => p.action === "propose_refund");
    const total = refund && (refund.params as RefundParams).quote.total;
    const asked = c.orders ? await tx.select({ id: ticketOrders.id }).from(ticketOrders).where(and(eq(ticketOrders.orgId, orgId), isNull(ticketOrders.verifiedBy))) : [];
    const runs = await tx.select({ cost: agentRuns.costUsd }).from(agentRuns).where(eq(agentRuns.orgId, orgId));
    return {
      ...(c.orders && { refund: total ? `${total.amount} ${total.currency}` : null, returns: proposed.some((p) => p.action === "propose_return"), asked: asked.length > 0 }),
      id: c.id, finished, seconds, access: access ? `${access.system}/${access.level}` : null,
      approversAsked: (await tx.select({ id: approvals.id }).from(approvals).where(eq(approvals.orgId, orgId))).length, costUsd: runs.reduce((sum, r) => sum + Number(r.cost), 0),
      type: (sorted?.result as { type: string } | null)?.type ?? null, reasons: sorted?.escalationReasons ?? [],
      draft: draft?.body ?? null, draftStatus: draft?.status ?? null,
      claims: (draft?.checks as { claims: Result["claims"] } | undefined)?.claims ?? [],
    };
  });
}
