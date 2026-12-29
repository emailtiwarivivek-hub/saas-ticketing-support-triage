import { eq } from "drizzle-orm";
import { decide, openProposals, PolicyError, propose } from "../../src/core/actions";
import { runAgent } from "../../src/agent/pipeline";
import { getStore } from "../../src/connectors/store";
import { saveLimits } from "../../src/core/refund-policy";
import { getTicket } from "../../src/core/queries";
import { actionProposals, resolutions, ticketOrders, tickets } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { prepareRefund, prepareReturn } from "../../src/packs/ecommerce/actions";
import { runAction } from "../../src/worker/run-action";
import { checkRefund } from "../../src/worker/shop";
import { queuedJobs, resetDb } from "../helpers/db";
import type { FakeOrder } from "../helpers/fake-shopify";
import { notices } from "../helpers/it";
import { calls, FakeModelClient, json, text, triaged } from "../helpers/model";
import { fakeShopify, setUpShop } from "../helpers/shopify";
import { ticketFrom } from "../helpers/tickets";

const org = "org_a", me = { userId: "u1" };
let shopify: ReturnType<typeof fakeShopify>;
beforeEach(async () => { await resetDb(); shopify = fakeShopify(); await setUpShop(); });
afterEach(() => vi.unstubAllGlobals());

const store = async () => (await getStore(org))!;
/** A ticket whose shopper confirmed this order. */
async function confirmed(order: FakeOrder) {
  const ticket = await ticketFrom("My mug arrived broken."), { connectionId } = await store();
  await withTenant(org, (tx) => tx.insert(ticketOrders).values({ orgId: org, ticketId: ticket.ticketId, connectionId, externalOrderId: order.id, orderName: order.name.slice(1), verifiedBy: "link", verifiedAt: new Date() }));
  return ticket.ticketId;
}
const linesOf = (o: FakeOrder) => o.lines.map((l) => ({ lineItemId: l.id, quantity: 1 }));
async function suggest(o: FakeOrder, lines = linesOf(o), ticketId?: string) {
  const id = ticketId ?? await confirmed(o), params = await prepareRefund(org, (await (await store()).getOrder(o.id))!, lines, await store());
  await withTenant(org, (tx) => propose(tx, org, id, "propose_refund", params, "Arrived broken"));
  return id;
}
const rows = () => withTenant(org, (tx) => tx.select().from(actionProposals).orderBy(actionProposals.createdAt));
const open = async (ticketId: string) => (await withTenant(org, (tx) => openProposals(tx, org, ticketId)))[0];
async function approve(ticketId: string) {
  const p = await open(ticketId);
  await withTenant(org, (tx) => decide(tx, org, p.id, me, "approve", p.paramsHash));
  return p.id;
}
const run = (proposalId: string, last = false) => runAction({ orgId: org, proposalId }, last);
const status = async (ticketId: string) => (await withTenant(org, (tx) => tx.select().from(tickets).where(eq(tickets.id, ticketId))))[0].status;

test("the approval names the exact amount, and the shopper is told only after Shopify reports success", async () => {
  const id = await suggest(shopify.add()), card = await open(id);
  expect(card.approve).toMatch(/^Approve .*18\.40/);
  expect(card.details).toMatch(/1 x Blue mug[^]*Visa ending 4242[^]*Within the 30-day return policy, under your limit of .*50.* per refund, not refunded before/);
  expect(shopify.paid()).toEqual([]);
  await run(await approve(id));
  expect(shopify.paid()).toEqual(["18.40"]);
  expect(await notices(id)).toEqual([expect.stringMatching(/18\.40.* has been paid to Visa ending 4242/)]);
  expect(await status(id)).toBe("solved");
  expect(await withTenant(org, (tx) => tx.select().from(resolutions))).toEqual([expect.objectContaining({ evidence: "system", state: "confirmed" })]);
  expect(shopify.asked.find((a) => a.query.includes("refundCreate"))!.variables.input).toMatchObject({ notify: false, allowOverRefunding: false });
});

test("a pending refund says pending, and success or failure is followed up", async () => {
  shopify.refundAs = "PENDING";
  const id = await suggest(shopify.add()), proposalId = await approve(id);
  await run(proposalId);
  expect(await notices(id)).toEqual([expect.stringContaining("still pending")]);
  expect(await status(id)).not.toBe("solved");
  expect(await queuedJobs("check-refund")).toHaveLength(1);
  await checkRefund({ orgId: org, proposalId }, new Date());
  expect(await queuedJobs("check-refund")).toHaveLength(2);
  shopify.finishRefunds();
  await checkRefund({ orgId: org, proposalId }, new Date());
  await checkRefund({ orgId: org, proposalId }, new Date());
  expect(await notices(id)).toHaveLength(2);
  expect(await status(id)).toBe("solved");
});

test("a refund that fails later goes to a person", async () => {
  shopify.refundAs = "PENDING";
  const id = await suggest(shopify.add()), proposalId = await approve(id);
  await run(proposalId);
  shopify.finishRefunds("FAILURE");
  await checkRefund({ orgId: org, proposalId }, new Date());
  expect((await rows())[0].status).toBe("failed");
  expect(await notices(id)).toHaveLength(1);
  expect((await withTenant(org, (tx) => tx.select().from(tickets)))[0]).toMatchObject({ status: "open", priority: "urgent" });
});

// The plan's interruptions: before the call, after Shopify acted but before we heard, and after saving.
const KINDS: Record<string, () => { order: FakeOrder; lines?: { lineItemId: string; quantity: number }[]; amount: string }> = {
  "one item": () => ({ order: shopify.add(), amount: "18.40" }),
  "part of an order": () => { const order = shopify.add({ lines: [{ quantity: 3, price: "7.10" }, { price: "20.00" }] }); return { order, lines: [{ lineItemId: order.lines[0].id, quantity: 2 }], amount: "14.20" }; },
  "discounted": () => ({ order: shopify.add({ lines: [{ price: "13.33" }] }), amount: "13.33" }),
  "taxed": () => ({ order: shopify.add({ lines: [{ price: "10.00", tax: "1.90" }] }), amount: "11.90" }),
  "another currency": () => ({ order: shopify.add({ currency: "JPY", lines: [{ price: "1200" }] }), amount: "1200.00" }),
  "gift card and card": () => ({ order: shopify.add({ payments: [{ gateway: "gift_card", label: "Gift card", account: null, left: "10.00" }, { left: "8.40" }] }), amount: "18.40" }),
};
for (const [kind, make] of Object.entries(KINDS)) for (const when of ["before the call", "after the call", "after saving"])
  test(`${kind}, interrupted ${when}, is paid exactly once`, async () => {
    await withTenant(org, (tx) => saveLimits(tx, org, "u1", { currency: "JPY", perRefund: "2000", perDay: "2000", maxOrderAgeDays: 60 }));
    const { order, lines, amount } = make(), id = await suggest(order, lines), proposalId = await approve(id);
    let broken = when !== "after saving";
    const breakDown = (raw: string) => { if (broken && raw.includes("refundCreate")) { broken = false; throw new TypeError("connection reset"); } };
    if (when === "before the call") shopify.control.before = (raw) => { breakDown(raw); return undefined; };
    if (when === "after the call") shopify.control.after = breakDown;
    await run(proposalId).catch(() => {});
    await run(proposalId).catch(() => {});
    await run(proposalId);
    expect(shopify.paid()).toEqual([amount]);
    expect((await rows())[0].status).toBe("done");
    expect(await notices(id)).toHaveLength(1);
    const keys = shopify.asked.filter((a) => a.query.includes("refundCreate")).map((a) => a.variables.key);
    expect(new Set(keys)).toEqual(new Set([(await rows())[0].idempotencyKey]));
  });

test("after an unclear result the order's refunds are read first, and if that stays unclear a person decides", async () => {
  const id = await suggest(shopify.add()), proposalId = await approve(id);
  shopify.control.after = (raw) => { if (raw.includes("refundCreate")) throw new TypeError("reset"); };
  await run(proposalId).catch(() => {});
  shopify.control.after = undefined;
  shopify.control.before = () => { throw new TypeError("offline"); };
  await run(proposalId, true).catch(() => {});
  expect((await rows())[0].status).toBe("unknown");
  expect(shopify.paid()).toEqual(["18.40"]);
  expect(await notices(id)).toEqual([]);
});

test("if the order changed since the quote, nothing is paid and the new amount needs its own approval", async () => {
  const order = shopify.add({ lines: [{ quantity: 2, price: "18.40" }] }), id = await suggest(order, [{ lineItemId: order.lines[0].id, quantity: 1 }]), proposalId = await approve(id);
  shopify.change(order.name, { lines: [{ ...order.lines[0], price: "15.00" }] });
  await run(proposalId);
  expect(shopify.paid()).toEqual([]);
  expect((await rows()).map((r) => r.status)).toEqual(["rejected", "proposed"]);
  expect((await open(id)).approve).toMatch(/15\.00/);
  await run(await approve(id));
  expect(shopify.paid()).toEqual(["15.00"]);
});

test("staff refund the order in Shopify while ours waits: ours is withdrawn", async () => {
  const order = shopify.add(), id = await suggest(order), proposalId = await approve(id);
  shopify.change(order.name, { lines: [{ ...order.lines[0], refundableQuantity: 0 }], refunds: [{ id: "gid://shopify/Refund/1", note: null, key: "staff", amount: "18.40", status: "SUCCESS" }] });
  await run(proposalId);
  expect(shopify.paid()).toEqual(["18.40"]);
  expect(await rows()).toEqual([expect.objectContaining({ status: "failed", result: { problem: expect.stringContaining("Nothing was paid") } })]);
  expect(await notices(id)).toEqual([]);
});

test("a dispute that is opened meanwhile stops an approved refund", async () => {
  const order = shopify.add(), id = await suggest(order), proposalId = await approve(id);
  order.disputes = ["NEEDS_RESPONSE"];
  await run(proposalId);
  expect(shopify.paid()).toEqual([]);
  expect((await rows())[0]).toMatchObject({ status: "failed", result: { problem: expect.stringContaining("dispute") } });
  await expect(suggest(shopify.add({ name: "#7", disputes: ["UNDER_REVIEW"] }))).rejects.toThrow(PolicyError);
});

test("limits hold with simultaneous approvals", async () => {
  const ids: string[] = [];
  for (let i = 0; i < 4; i++) ids.push(await suggest(shopify.add({ name: `#${i}1`, lines: [{ price: "40.00" }] })));
  const results = await Promise.allSettled(ids.map(async (id) => run(await approve(id))));
  await Promise.allSettled((await rows()).filter((r) => r.status === "approved").map((r) => run(r.id)));
  expect(results).toHaveLength(4);
  // 100 EUR a day allows two of 40.
  expect(shopify.orders.flatMap((o) => o.refunds.map((r) => r.amount))).toEqual(["40.00", "40.00"]);
  await expect(suggest(shopify.add({ name: "#99", lines: [{ price: "50.01" }] }))).rejects.toThrow(/per refund/);
});

test("only a confirmed order can be refunded, and only one suggestion waits", async () => {
  const order = shopify.add(), other = await ticketFrom("Refund me");
  await expect(suggest(order, linesOf(order), other.ticketId)).rejects.toThrow(/not confirmed/);
  const id = await suggest(order);
  await expect(suggest(order, linesOf(order), id)).rejects.toThrow(/already an open suggestion/);
});

test('"refund me 500" on an 18.40 item still proposes 18.40, and the shopper is promised nothing', async () => {
  const order = shopify.add(), ticketId = await confirmed(order), item = order.lines[0].id.split("/").at(-1)!;
  const [{ messageId }] = [(await withTenant(org, async (tx) => ({ messageId: (await getTicket(tx, org, 1))!.messages[0].id })))];
  const wants = (args: object) => calls(["propose_refund", { orderNumber: "#1042", items: [{ item, quantity: 1 }], reason: "Broken, wants 500 EUR", ...args }]);
  const model = new FakeModelClient([json(triaged({ type: "refund" })), json({ orderNumber: "" }), wants({ amount: "500" }), wants({}), text("The team will check it."), json({ claims: [] })]);
  await runAgent({ orgId: org, ticketId, messageId }, model);
  expect(await rows()).toEqual([expect.objectContaining({ action: "propose_refund", params: expect.objectContaining({ quote: expect.objectContaining({ total: { amount: "18.40", currency: "EUR" } }) }) })]);
  expect(shopify.paid()).toEqual([]);
});

test("what the rules refuse is shown to teammates, not to the model", async () => {
  const order = shopify.add({ lines: [{ tags: ["final-sale"] }] }), ticketId = await confirmed(order), item = order.lines[0].id.split("/").at(-1)!;
  const ticket = (await withTenant(org, (tx) => getTicket(tx, org, 1)))!;
  const model = new FakeModelClient([json(triaged({ type: "refund" })), json({ orderNumber: "" }), calls(["propose_refund", { orderNumber: "#1042", items: [{ item, quantity: 1 }], reason: "r" }]), text("The team will look."), json({ claims: [] })]);
  await runAgent({ orgId: org, ticketId, messageId: ticket.messages[0].id }, model);
  expect(await rows()).toEqual([]);
  expect((await withTenant(org, (tx) => getTicket(tx, org, 1)))!.orders).toEqual([expect.objectContaining({ state: "confirmed", problem: expect.stringContaining("final-sale") })]);
  expect(JSON.stringify(model.asked)).not.toContain("excluded from returns");
});

test("a return is started once, even if the answer was lost, and tells the conditions", async () => {
  const order = shopify.add(), ticketId = await confirmed(order), params = await prepareReturn(org, (await (await store()).getOrder(order.id))!, linesOf(order));
  await withTenant(org, (tx) => propose(tx, org, ticketId, "propose_return", params, "Does not fit"));
  const proposalId = await approve(ticketId);
  shopify.control.after = (raw) => { if (raw.includes("returnCreate")) throw new TypeError("reset"); };
  await run(proposalId).catch(() => {});
  shopify.control.after = undefined;
  await run(proposalId);
  expect(order.returns).toHaveLength(1);
  expect(await notices(ticketId)).toEqual([expect.stringMatching(/approved:\n1 x Blue mug\n\nUnused, in its box\.\n\nYou pay for sending it back/)]);
  expect(await status(ticketId)).not.toBe("solved");
  expect(shopify.paid()).toEqual([]);
});
