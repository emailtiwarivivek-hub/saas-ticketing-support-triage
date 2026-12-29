import { runAgent } from "../../src/agent/pipeline";
import { describeOrder } from "../../src/agent/tools/get-order";
import { getStore, type Order } from "../../src/connectors/store";
import { drafts, triageResults } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { ecommerce } from "../../src/packs/ecommerce";
import { escalationReasons } from "../../src/core/escalation";
import type { OutgoingEmail } from "../../src/email/mailer";
import { alertSpike } from "../../src/worker/shop";
import { queuedJobs, resetDb } from "../helpers/db";
import { orgRow } from "../helpers/it";
import { brief, calls, FakeModelClient, json, text, triaged } from "../helpers/model";
import { fakeShopify, setUpShop } from "../helpers/shopify";
import { ticketFrom } from "../helpers/tickets";

let shopify: ReturnType<typeof fakeShopify>;
beforeEach(async () => { await resetDb(); shopify = fakeShopify(); await setUpShop(); });
afterEach(() => vi.unstubAllGlobals());

const now = new Date("2027-01-10T08:30:00Z");
const read = async (o: Parameters<typeof shopify.add>[0] = {}): Promise<Order> => (await (await getStore("org_a"))!.getOrder(shopify.add(o).id))!;
const sorted = (type: string) => json(triaged({ type }));

test("order status uses live delivery data, gives its time, and counts as a cited source", async () => {
  shopify.add();
  const ticket = await ticketFrom("Where is order #1042?"), id = `order-${shopify.orders[0].id.split("/").at(-1)}`;
  const model = new FakeModelClient([sorted("order_status"), json({ orderNumber: "#1042" }), calls(["get_order", { orderNumber: "#1042" }]), text(`It was delivered. [[${id}]]`), json({ claims: [{ text: "It was delivered", supported: true, reason: "r" }] })]);
  await runAgent(ticket, model);
  const [draft] = await withTenant("org_a", (tx) => tx.select().from(drafts));
  expect(draft).toMatchObject({ status: "ready", body: expect.stringContaining("It was delivered.") });
  expect(JSON.stringify(draft.citations)).toContain("Order #1042");
  expect(JSON.stringify(model.asked.at(-1)!.request)).toMatch(/read live from the store on \d{4}-\d\d-\d\d at \d\d:\d\d UTC/);
});

test("a late parcel is described honestly, with no invented delivery date", async () => {
  const late = await read({ shipments: [{ displayStatus: "IN_TRANSIT", deliveredAt: null, estimatedDeliveryAt: "2027-01-05T00:00:00Z" }] });
  expect(describeOrder(late, false, now)).toMatch(/expected on 2027-01-05, so it is late\. The carrier gave no new date\./);
  const unknown = await read({ shipments: [{ displayStatus: "IN_TRANSIT", deliveredAt: null, estimatedDeliveryAt: null }] });
  expect(describeOrder(unknown, false, now)).toContain("The carrier gave no delivery date.");
});

test("a shipped order is too late to change, and one that never left is not", async () => {
  expect(describeOrder(await read(), true, now)).toContain("too late to change its address or cancel it");
  expect(describeOrder(await read({ shipments: [] }), true, now)).toContain("Nothing has been shipped yet.");
  expect(describeOrder(await read({ shipments: [{ displayStatus: "CANCELED", deliveredAt: null }] }), true, now)).toContain("Nothing has been shipped yet.");
});

test("injuries, allergies and disputes escalate without the model, and ordinary words do not", async () => {
  const reasons = (t: string) => escalationReasons({ text: t, triage: null, tier: "standard", pack: ecommerce });
  for (const t of ["My son had an allergic reaction to the soap", "The kettle caught fire", "I cut my hand on the glass", "the charger gave me an electric shock", "It burned my skin"]) expect([t, reasons(t)]).toEqual([t, ["product_safety"]]);
  for (const t of ["I opened a chargeback", "I'll file a dispute with my bank", "I don't recognise this charge", "My bank will reverse the payment"]) expect([t, reasons(t)]).toEqual([t, expect.arrayContaining(["payment_dispute"])]);
  for (const t of ["Where is my order?", "The mug arrived broken", "Can I return a shirt that is too small?", "Is the burnt orange one in stock?", "My bank card expired, can I pay by PayPal?", "The box was cut open"]) expect([t, reasons(t)]).toEqual([t, []]);
  const ticket = await ticketFrom("My daughter got a rash from the scarf"), model = new FakeModelClient([sorted("product_question"), json(brief())]);
  await runAgent(ticket, model);
  expect((await withTenant("org_a", (tx) => tx.select().from(triageResults)))[0].escalationReasons).toEqual(["product_safety"]);
  expect(await withTenant("org_a", (tx) => tx.select().from(drafts))).toEqual([]);
});

test('50 similar "where is my order" tickets raise one alert about a possible delivery problem', async () => {
  await orgRow();
  for (let i = 0; i < 50; i++) await runAgent(await ticketFrom("Where is my parcel?", { email: `s${i}@x.com` }), new FakeModelClient([sorted("order_status"), json({ orderNumber: "" }), text("Which order?"), json({ claims: [] })]));
  const jobs = await queuedJobs("spike-alert"), sent: OutgoingEmail[] = [];
  expect(jobs).toHaveLength(1);
  await alertSpike(jobs[0].data, { send: async (m) => { sent.push(m); } });
  expect(sent).toEqual([expect.objectContaining({ to: "zoe@acme.test", text: expect.stringMatching(/order status/i) })]);
}, 60_000);
