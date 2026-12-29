import * as actions from "../../../src/app/(app)/settings/connections/actions";
import { GET as EXPORT } from "../../../src/app/api/export/route";
import { GET } from "../../../src/app/api/oauth/[provider]/callback/route";
import { POST } from "../../../src/app/api/webhooks/shopify/route";
import { getConnection } from "../../../src/connectors/connections";
import { ConnectionLostError, ProtectedDataError, ServiceUnavailableError } from "../../../src/connectors/errors";
import { isShop, readShop } from "../../../src/connectors/shopify/api";
import { getStore } from "../../../src/connectors/store";
import { contacts, messages, ticketOrders, webhookEvents } from "../../../src/db/schema";
import { withTenant } from "../../../src/db/tenant";
import { handlePrivacy } from "../../../src/worker/shop";
import type { OutgoingEmail } from "../../../src/email/mailer";
import { createOrg, signedInUser } from "../../helpers/auth";
import { queuedJobs, resetDb } from "../../helpers/db";
import { SHOP } from "../../helpers/fake-shopify";
import { orgRow } from "../../helpers/it";
import { connectShopify, fakeShopify } from "../../helpers/shopify";
import { ticketFrom } from "../../helpers/tickets";

const request = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => request.headers }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${to}`); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

beforeEach(async () => { await resetDb(); request.headers = new Headers(); });
afterEach(() => vi.unstubAllGlobals());

const hook = (event: { raw: string; headers: Record<string, string> }) => POST(new Request("http://localhost/api/webhooks/shopify", { method: "POST", body: event.raw, headers: event.headers })).then((r) => r.status);
const events = () => withTenant("org_a", (tx) => tx.select().from(webhookEvents));
const orders = () => withTenant("org_a", (tx) => tx.select().from(ticketOrders));
async function privacyMails() {
  const sent: OutgoingEmail[] = [];
  for (const { data } of await queuedJobs("shop-privacy")) await handlePrivacy(data, { send: async (m) => { sent.push(m); } });
  return sent;
}
async function orderOnTicket(externalOrderId = "gid://shopify/Order/7") {
  const { ticketId } = await ticketFrom("Where is it?"), connectionId = (await getConnection("org_a", "shopify"))!.id;
  await withTenant("org_a", (tx) => tx.insert(ticketOrders).values({ orgId: "org_a", ticketId, connectionId, externalOrderId, orderName: "1042" }));
  return ticketId;
}

test("the shop domain must end in .myshopify.com", () => {
  for (const typed of ["acme", "ACME.myshopify.com", "https://acme.myshopify.com/admin"]) expect(readShop(typed)).toBe(SHOP);
  for (const typed of ["", "acme.com", "acme.myshopify.com.evil.test", "evil.test/acme.myshopify.com", "a b", "-a", "evil.test#.myshopify.com"]) expect(readShop(typed)).toBeNull();
  expect(isShop("evil.test/?.myshopify.com")).toBe(false);
});

test("connecting needs Shopify's signature and the named shop", async () => {
  const owner = await signedInUser("owner@acme.com"), org = await createOrg(owner, "acme"), shopify = fakeShopify();
  request.headers = owner.headers;
  const finish = async (o: { shop?: string; secret?: string } = {}) => {
    const form = new FormData(); form.set("provider", "shopify"); form.set("account", "acme");
    const url = new URL((await actions.connectAction({}, form).catch((e) => e as Error) as Error).message.replace("redirect ", ""));
    expect(url.origin).toBe(`https://${SHOP}`);
    expect(url.searchParams.get("scope")).not.toMatch(/customers|write_products/);
    return GET(new Request(`http://localhost/api/oauth/shopify/callback?${shopify.signedAnswer(url.searchParams.get("state")!, o)}`), { params: Promise.resolve({ provider: "shopify" }) })
      .then((r) => new URL(r.headers.get("location")!).searchParams.get("result"));
  };
  expect(await finish({ secret: "wrong" })).not.toBe("connected");
  expect(await finish({ shop: "other.myshopify.com" })).toBe("account");
  expect(await getConnection(org.id, "shopify")).toBeNull();
  expect(await finish()).toBe("connected");
  expect(await getConnection(org.id, "shopify")).toMatchObject({ account: SHOP, status: "active", settings: { needsDataApproval: false } });
  shopify.approved = false;
  expect(await finish()).toBe("connected");
  expect((await getConnection(org.id, "shopify"))!.settings.needsDataApproval).toBe(true);
});

test("missing data approval shows a setup problem instead of a missing customer", async () => {
  await connectShopify();
  const shopify = fakeShopify(), store = (await getStore("org_a"))!;
  shopify.add();
  shopify.approved = false;
  await expect(store.findOrders({ email: "dana@x.com" })).rejects.toThrow(ProtectedDataError);
  expect((await getConnection("org_a", "shopify"))!.settings.needsDataApproval).toBe(true);
});

test("an order number finds only that order, and cannot widen the search", async () => {
  await connectShopify();
  const shopify = fakeShopify(), store = (await getStore("org_a"))!;
  shopify.add(); shopify.add({ name: "#10421" });
  expect((await store.findOrders({ orderName: "1042" })).map((o) => o.name)).toEqual(["#1042"]);
  await store.findOrders({ orderName: '1" OR name:"*' });
  expect(shopify.asked.at(-1)!.variables.q).toBe('name:"1 OR name:*"');
});

test("cost-based throttling slows requests and retries", async () => {
  await connectShopify();
  const shopify = fakeShopify(), store = (await getStore("org_a"))!;
  shopify.add();
  shopify.cost = { requestedQueryCost: 100, throttleStatus: { maximumAvailable: 1000, currentlyAvailable: 50, restoreRate: 50 } };
  await store.findOrders({ email: "dana@x.com" });
  expect(shopify.control.waited).toEqual([]);
  await store.findOrders({ email: "dana@x.com" });
  // A quarter is left for the shop's other apps: 200 points at 50 a second.
  expect(shopify.control.waited[0]).toBeGreaterThan(3500);

  shopify.control.waited.length = 0;
  shopify.cost = null;
  let refused = 0;
  const throttled = () => Response.json({ errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }], extensions: { cost: { requestedQueryCost: 600, throttleStatus: { maximumAvailable: 1000, currentlyAvailable: 500, restoreRate: 50 } } } });
  shopify.control.before = () => refused++ < 2 ? throttled() : undefined;
  expect(await store.findOrders({ email: "dana@x.com" })).toHaveLength(1);
  expect(shopify.control.waited).toContain(2000);
  shopify.control.before = throttled;
  await expect(store.findOrders({ email: "dana@x.com" })).rejects.toThrow(ServiceUnavailableError);
});

test("a refused token is renewed once, and then someone must connect again", async () => {
  await connectShopify();
  const shopify = fakeShopify(), store = (await getStore("org_a"))!;
  shopify.add();
  shopify.control.before = (raw, token) => token === "SECRET-access" ? new Response("", { status: 401 }) : undefined;
  expect(await store.findOrders({ email: "dana@x.com" })).toHaveLength(1);
  shopify.uninstalled = true;
  await expect(store.findOrders({ email: "dana@x.com" })).rejects.toThrow(ConnectionLostError);
  expect((await getConnection("org_a", "shopify"))!.status).toBe("needs_attention");
});

describe("webhooks", () => {
  test("forged ones are rejected, and an unknown shop learns nothing", async () => {
    await connectShopify();
    const shopify = fakeShopify(), good = shopify.event("app/uninstalled");
    expect(await hook(shopify.event("app/uninstalled", {}, { secret: "wrong" }))).toBe(401);
    expect(await hook({ ...good, raw: `${good.raw} ` })).toBe(401);
    expect(await hook({ ...good, headers: {} })).toBe(401);
    expect(await hook(shopify.event("app/uninstalled", {}, { shop: "other.myshopify.com" }))).toBe(200);
    expect(await hook(shopify.event("orders/create"))).toBe(200);
    expect((await getConnection("org_a", "shopify"))!.status).toBe("active");
    expect(await events()).toEqual([]);
  });

  test("uninstalling removes the credentials and what we knew about orders", async () => {
    await connectShopify();
    const shopify = fakeShopify();
    await orderOnTicket();
    expect(await hook(shopify.event("app/uninstalled"))).toBe(200);
    expect(await getStore("org_a")).toBeNull();
    expect(await orders()).toEqual([]);
    expect(await hook(shopify.event("app/uninstalled"))).toBe(200);
    expect(await hook(shopify.event("shop/redact"))).toBe(200);
  });

  test("a shopper's request for their data reaches the admins with a download of only that person", async () => {
    await orgRow(); await connectShopify();
    const shopify = fakeShopify();
    await orderOnTicket(); await ticketFrom("Private words of Eve", { email: "eve@x.com", name: "Eve" });
    const event = shopify.event("customers/data_request", { customer: { email: "DANA@x.com" }, orders_requested: [7] });
    expect(await hook(event)).toBe(200);
    expect(await hook(event)).toBe(200);
    expect(JSON.stringify(await events())).not.toMatch(/dana/i);
    const [mail, ...more] = await privacyMails();
    expect(more).toEqual([]);
    expect(mail).toMatchObject({ to: "zoe@acme.test", text: expect.stringContaining("dana@x.com") });
    const owner = await signedInUser("owner@acme.com"), org = await createOrg(owner, "acme");
    request.headers = owner.headers;
    const { ticketId } = await ticketFrom("My own words", { orgId: org.id }), other = await ticketFrom("Private words of Eve", { orgId: org.id, email: "eve@x.com", name: "Eve" });
    const people = await withTenant(org.id, (tx) => tx.select().from(contacts)), dana = people.find((c) => c.email === "dana@x.com")!;
    const file = await (await EXPORT(new Request(`http://localhost/api/export?contact=${dana.id}`))).text();
    expect(file).toContain("My own words"); expect(file).toContain(ticketId);
    expect(file).not.toMatch(/Eve/); expect(file).not.toContain(other.ticketId);
    expect((await EXPORT(new Request("http://localhost/api/export?contact=x"))).status).toBe(404);
  });

  test("a request to erase a shopper erases them and their orders here", async () => {
    await orgRow(); await connectShopify();
    const shopify = fakeShopify();
    await orderOnTicket();
    await hook(shopify.event("customers/redact", { customer: { email: "dana@x.com" }, orders_to_redact: [7] }));
    expect(await privacyMails()).toEqual([]);
    expect(await orders()).toEqual([]);
    expect(JSON.stringify(await withTenant("org_a", async (tx) => [await tx.select().from(contacts), await tx.select().from(messages)]))).not.toMatch(/dana@x|Where is it/);
    expect((await events())[0].processedAt).not.toBeNull();
  });
});
