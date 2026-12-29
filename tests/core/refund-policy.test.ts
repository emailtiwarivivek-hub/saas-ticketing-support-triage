import { checkRefund, checkReturn, type OrderFacts } from "../../src/core/refund-policy";

const now = new Date("2027-01-31T12:00:00Z"), ago = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
const order: OrderFacts = { createdAt: ago(10), cancelledAt: null, disputes: [], complete: true, deliveredAt: ago(5), tags: [] };
const limits = { perRefund: "50", perDay: "100", currency: "EUR", maxOrderAgeDays: 60 };
const policy = { windowDays: 30, conditions: "", excludedTags: ["final-sale"], returnShippingPaidBy: "store" as const };
const eur = (amount: string) => ({ amount, currency: "EUR" });
const check = (o: { total?: { amount: string; currency: string }; order?: Partial<OrderFacts>; limits?: Partial<typeof limits> | null; today?: string; policy?: typeof policy | null } = {}) =>
  checkRefund({ quote: { total: o.total ?? eur("18.40") }, order: { ...order, ...o.order }, limits: o.limits === null ? null : { ...limits, ...o.limits }, refundedToday: eur(o.today ?? "0"), policy: o.policy === undefined ? policy : o.policy, now });

test("an ordinary refund is allowed", () => expect(check()).toEqual({ allowed: true, reasons: [] }));

test("limits of zero, and no limits, block every refund", () => {
  for (const l of [null, { perRefund: "0", perDay: "0" }, { perDay: "0" }]) expect(check({ limits: l, total: eur("0.01") }).allowed).toBe(false);
});

test("a limit is exact to the cent, for one refund and for the day", () => {
  expect(check({ total: eur("50.00") }).allowed).toBe(true);
  expect(check({ total: eur("50.01") }).reasons).toEqual([expect.stringContaining("per refund")]);
  expect(check({ total: eur("30.30"), today: "69.70" }).allowed).toBe(true);
  expect(check({ total: eur("30.31"), today: "69.70" }).reasons).toEqual([expect.stringContaining("24 hours")]);
});

test("limits in one currency are never compared with another", () => {
  expect(check({ total: { amount: "1.00", currency: "USD" } }).reasons).toEqual(["No refund limit is set for USD."]);
});

test("an open dispute blocks the refund, and so do lost ones", () => {
  for (const d of ["NEEDS_RESPONSE", "UNDER_REVIEW", "LOST", "ACCEPTED", "CHARGE_REFUNDED", "SOMETHING_NEW"]) expect(check({ order: { disputes: ["WON", d] } }).reasons).toEqual([expect.stringContaining("dispute")]);
  expect(check({ order: { disputes: ["WON", "PREVENTED"] } }).allowed).toBe(true);
});

test("the return window counts from delivery, and the order's age and excluded products count too", () => {
  expect(check({ order: { deliveredAt: ago(30) } }).allowed).toBe(true);
  expect(check({ order: { deliveredAt: ago(30.1) } }).allowed).toBe(false);
  // Never arrived: there is no window, only the age of the order.
  expect(check({ order: { deliveredAt: null, createdAt: ago(59) } }).allowed).toBe(true);
  expect(check({ order: { deliveredAt: null, createdAt: ago(61) } }).allowed).toBe(false);
  expect(check({ order: { tags: ["Final-Sale"] } }).allowed).toBe(false);
  expect(check({ order: { complete: false } }).allowed).toBe(false);
  expect(check({ policy: null }).allowed).toBe(false);
  expect(check({ total: eur("0.00") }).reasons).toEqual(["Nothing is left to refund for these items."]);
  expect(checkReturn({ order: { ...order, deliveredAt: ago(31) }, policy, now }).allowed).toBe(false);
  expect(checkReturn({ order, policy, now }).allowed).toBe(true);
});
