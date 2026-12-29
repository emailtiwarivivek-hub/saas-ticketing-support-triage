import { runAgent } from "../../src/agent/pipeline";
import { setMode } from "../../src/core/autonomy";
import { answerOrderQuestion, ASK_TEXT, findOrderQuestion, readOrderName } from "../../src/core/shopper";
import { drafts, tickets, triageResults } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import type { OutgoingEmail } from "../../src/email/mailer";
import { sendOrderMail } from "../../src/worker/shop";
import { queuedJobs, resetDb } from "../helpers/db";
import { notices, orgRow } from "../helpers/it";
import { brief, calls, FakeModelClient, json, text, triaged } from "../helpers/model";
import { fakeShopify, ordersOf, orderToken, setUpShop } from "../helpers/shopify";
import { ticketFrom } from "../helpers/tickets";

let shopify: ReturnType<typeof fakeShopify>;
beforeEach(async () => { await resetDb(); shopify = fakeShopify(); await setUpShop(); });
afterEach(() => vi.unstubAllGlobals());

const names = (orderNumber: string) => json({ orderNumber }), sorted = (type: string) => json(triaged({ type }));
const looks = (orderNumber = "") => calls(["get_order", { orderNumber }]);
/** What get_order told the model. */
const told = (model: FakeModelClient) => JSON.stringify(model.asked.filter((a) => a.step === "investigate").at(-1)!.request.contents.at(-1));
const asks = async (type: string, orderNumber: string, o: { email?: string; more?: Parameters<typeof json>[0][] } = {}) => {
  const ticket = await ticketFrom(`About order ${orderNumber}, please help.`, { email: o.email }), model = new FakeModelClient([sorted(type), names(orderNumber), looks(orderNumber), text("Which one?"), json({ claims: [] })]);
  await runAgent(ticket, model);
  return { ...ticket, model };
};
async function orderMails() {
  const sent: OutgoingEmail[] = [];
  for (const { data } of await queuedJobs("order-mail")) await sendOrderMail(data, { send: async (m) => { sent.push(m); } });
  return sent;
}
const ticketRow = async (id: string) => (await withTenant("org_a", (tx) => tx.select().from(tickets))).find((t) => t.id === id)!;

test("only what can be an order number is read", () => {
  for (const typed of ["#1042", " 1042 ", "Order #1042", "No. 1042", "ab-1042"]) expect(readOrderName(typed)).toMatch(/1042$/);
  for (const typed of ["", "mug", "1042 OR 1043", "x".repeat(31) + "1", '1"']) expect(readOrderName(typed)).toBeNull();
});

test("an unconfirmed match tells only the general state, without amounts, items, tracking or an address", async () => {
  shopify.add();
  const { model, ticketId } = await asks("order_status", "#1042");
  const answer = told(model);
  expect(answer).toMatch(/Delivered on/); expect(answer).toMatch(/read live from the store on/);
  expect(answer).not.toMatch(/18\.40|mug|JD0140001|dana@/i);
  expect(await ordersOf(ticketId)).toEqual([]);
  expect(shopify.asked.every((a) => !/address|phone/i.test(a.query))).toBe(true);
});

test("a wrong number and someone else's order give exactly the same reply, and the link goes only to the address on the order", async () => {
  await orgRow();
  shopify.add({ name: "#2000", email: "eve@y.com" });
  const wrong = await asks("order_status", "#9999"), others = await asks("order_status", "#2000");
  for (const t of [wrong, others]) {
    expect(await notices(t.ticketId)).toEqual([ASK_TEXT]);
    expect(t.model.steps).toEqual(["triage", "order"]);
  }
  expect((await ticketRow(wrong.ticketId)).status).toBe((await ticketRow(others.ticketId)).status);
  const sent = await orderMails();
  expect(sent).toEqual([expect.objectContaining({ to: "eve@y.com", text: expect.stringContaining("dana@x.com") })]);
  expect(sent[0].text).toContain(`/order/${await orderToken(others.ticketId)}`);
});

test("an order is verified once its link is confirmed, only on that ticket, and opening the link changes nothing", async () => {
  shopify.add();
  const first = await asks("refund", "#1042"), token = await orderToken(first.ticketId), now = new Date();
  expect(first.model.steps).toEqual(["triage", "order"]);
  expect(await findOrderQuestion(token)).toMatchObject({ askedBy: "dana@x.com", answer: null });
  expect((await ordersOf(first.ticketId))[0].verifiedBy).toBeNull();
  expect(await answerOrderQuestion("wrong", true, now)).toBe(false);
  expect(await answerOrderQuestion(token, true, now)).toBe(true);
  expect(await answerOrderQuestion(token, false, now)).toBe(false);
  expect((await queuedJobs("run-agent")).at(-1)!.data).toMatchObject({ ticketId: first.ticketId, messageId: first.messageId });
  const model = new FakeModelClient([names("#1042"), looks("#1042"), text("We will check."), json({ claims: [] })]);
  await runAgent(first, model);
  expect(told(model)).toMatch(/Item \d+: 1 x Blue mug, .*18\.40/);
  expect(model.asked.at(-2)!.request.tools!.map((t) => t.name)).toEqual(expect.arrayContaining(["propose_refund", "propose_return"]));
  const second = await asks("refund", "#1042");
  expect(second.model.steps).toEqual(["triage", "order"]);
});

test("the owner of an order can say that it was not them, and a person takes over", async () => {
  shopify.add({ name: "#2000", email: "eve@y.com" });
  const { ticketId } = await asks("order_status", "#2000"), runs = (await queuedJobs("run-agent")).length;
  expect(await answerOrderQuestion(await orderToken(ticketId), false, new Date())).toBe(true);
  expect(await ticketRow(ticketId)).toMatchObject({ priority: "urgent" });
  expect(await queuedJobs("run-agent")).toHaveLength(runs);
});

test("several recent orders lead to a question that lists order numbers only", async () => {
  shopify.add(); shopify.add({ name: "#1050" });
  const ticket = await ticketFrom("Where is my order?"), model = new FakeModelClient([sorted("order_status"), names(""), looks(), text("Is it about #1042 or #1050?"), json({ claims: [] })]);
  await runAgent(ticket, model);
  expect(told(model)).toMatch(/#1042, #1050/);
  expect(told(model)).not.toMatch(/Delivered|18\.40/);
});

test("after 5 numbers in an hour, the ticket goes to a person", async () => {
  for (let i = 1; i <= 5; i++) expect(await notices((await asks("order_status", `#900${i}`)).ticketId)).toHaveLength(1);
  const ticket = await ticketFrom("About order #9006, please help."), model = new FakeModelClient([sorted("order_status"), names("#9006"), json(brief())]);
  await runAgent(ticket, model);
  expect(await notices(ticket.ticketId)).toEqual([]);
  expect(model.steps.at(-1)).toBe("handoff");
  expect((await withTenant("org_a", (tx) => tx.select().from(triageResults))).find((r) => r.ticketId === ticket.ticketId)!.escalationReasons).toEqual(["unverified"]);
});

test("one order's owner gets at most 3 emails an hour, whoever asks", async () => {
  await orgRow();
  shopify.add({ name: "#2000", email: "eve@y.com" });
  for (let i = 0; i < 5; i++) await asks("order_status", "#2000", { email: `a${i}@z.com` });
  expect(await orderMails()).toHaveLength(3);
});

test("the model cannot make up an order number, and in shadow mode nobody gets an email", async () => {
  shopify.add({ name: "#2000", email: "eve@y.com" });
  const ticket = await ticketFrom("Where is my parcel?"), model = new FakeModelClient([sorted("order_status"), names("#2000"), looks("#2000"), text("Which order?"), json({ claims: [] })]);
  await runAgent(ticket, model);
  expect(await ordersOf(ticket.ticketId)).toEqual([]);
  expect(told(model)).toContain("No order can be shown");
  await withTenant("org_a", (tx) => setMode(tx, "org_a", "u1", "order_status", "shadow"));
  const { ticketId } = await asks("order_status", "#2000");
  expect(await notices(ticketId)).toEqual([]);
  expect(await queuedJobs("order-mail")).toEqual([]);
});

test("when the store does not answer, the agent still answers from the articles", async () => {
  shopify.control.before = () => { throw new Error("offline"); };
  const ticket = await ticketFrom("About order #1042"), model = new FakeModelClient([sorted("order_status"), names("#1042"), text("We will look."), json({ claims: [] })]);
  await runAgent(ticket, model);
  expect(model.asked[2].request.tools!.map((t) => t.name)).not.toContain("get_order");
  expect(await withTenant("org_a", (tx) => tx.select().from(drafts))).toHaveLength(1);
});
