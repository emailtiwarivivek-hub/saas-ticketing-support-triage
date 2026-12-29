# Milestone 7: E-commerce Pack Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Shoppers get accurate order answers, and staff approve returns and refunds that are correct, within limits and never paid twice.

**Architecture:** A third pack on the unchanged core. Shopify is read live when needed. Code calculates refund amounts and enforces limits; the model only identifies what the shopper wants.

**Tech Stack:** Milestones 1-5, plus Shopify's GraphQL Admin API.

**Spec:** `docs/superpowers/specs/2026-12-27-support-desk-design.md`

**Gate:** start only with a signed-up store partner.

**State on 29 December 2026:** tasks 1-4 are built and tested against a stand-in for Shopify, before the gate was met, at the user's request. Differences from the plan:
- Sharing "nothing" beats helping: an order that does not match gives the shopper one fixed text, and the link goes to the address on the order.
- The agent finds the order number in a step of its own, before it writes. A number the shopper did not write is ignored.
- Refunds cover items only, without shipping costs. Cancelling and changing addresses stay with a person in Shopify.
- We do not ask for the scope for customers: the email address on the order is enough. Products are read for their tags only.
- Files are named `worker/shop.ts` and `connectors/shopify/webhook.ts` instead of `compliance.ts`, and there is no `rules.ts`.

## Global Constraints

All earlier constraints apply. Also:

- Every refund needs a person's approval. Refund limits start at zero until an admin sets them.
- Amounts come from Shopify and code, never from the model or the shopper's message.
- Order details are shared only with a verified shopper.
- Use one pinned Shopify API version, 2026-04 or later. From 2026-04, refund calls [must carry an idempotency key](https://shopify.dev/changelog/posts/making-idempotency-mandatory-for-inventory-adjustments-and-refund-mutations).
- Store no payment card data. If a card number arrives, mask it before storage.
- Commit after each task, with tests passing.

## Review Focus

1. **Someone gives another person's order number:** no detail is revealed, including whether it exists (Task 2).
2. **A refund request times out after Shopify accepted it:** the shopper is paid once (Task 4).
3. **Staff refund the order in Shopify while our proposal waits:** the proposal is recalculated or withdrawn (Task 4).
4. **The order uses another currency, a discount or a gift card:** the amount and method are right (Task 4).
5. **The shopper already opened a bank dispute:** no refund is proposed (Task 4).

## New tables

| Table | Main columns |
|---|---|
| `ticket_orders` | `ticket_id`, `connection_id`, `external_order_id`, `order_name`, `verified_by` |
| `refund_limits` | `per_refund`, `per_day`, `currency`, `max_order_age_days` |
| `return_policies` | `window_days`, `conditions`, `excluded_tags text[]`, `return_shipping_paid_by` |

---

### Task 1: Shopify connection and data access

**Files:** `src/connectors/shopify/{oauth,client,webhook,compliance}.ts`, routes under `src/app/api/{oauth,webhooks}/shopify/`; tests in `tests/connectors/shopify/`

**You do first:** create a Shopify partner account and test store, and request [protected customer data access](https://shopify.dev/docs/apps/launch/protected-customer-data). We need levels 1 and 2 because we use names and email addresses. Milestone 5's export, deletion and security work covers much of what they ask.

**Interfaces produced:**

```ts
interface Store {
  findOrders(input: { orderName?: string; email?: string }): Promise<Order[]>;
  getOrder(id: string): Promise<Order | null>;
  calculateRefund(orderId: string, lines: RefundLine[]): Promise<RefundQuote>;
  refund(orderId: string, quote: RefundQuote, idempotencyKey: string): Promise<{ refundId: string; status: "succeeded" | "pending" | "failed" }>;
}
type Money = { amount: string; currency: string };   // decimal string, never a floating-point number
type RefundLine = { lineItemId: string; quantity: number };
type RefundQuote = { orderId: string; orderUpdatedAt: string; lines: RefundLine[]; total: Money; destination: string };
```

- [x] **Tests**
  - `install and webhook signatures are verified`; `the shop domain must end in .myshopify.com`.
  - `missing data approval shows a setup message` instead of empty customer details.
  - `Shopify's three required privacy webhooks export or erase through milestone 5's functions`.
  - `uninstalling removes credentials and stops all jobs`.
  - `cost-based throttling slows requests and retries`.
- [x] **Implement** with read access to orders, customers, fulfilments and returns, plus write access for refunds and returns only. Shopify limits older orders by default; if the partner needs orders over 60 days old, request that access separately.
- [x] **Run**; commit `feat: shopify connection`.

---

### Task 2: Who is asking, and about which order

**Files:** `src/core/shopper.ts`, `src/agent/tools/get-order.ts`; tests in `tests/core/shopper.test.ts`

**Interfaces produced:** `resolveOrder(tx, scope: ToolScope, input: { orderName?: string }): Promise<{ status: "verified"; order: Order } | { status: "choose"; orderNames: string[] } | { status: "needs_verification" }>`

- [x] **Tests**
  - `an order whose email matches the ticket's contact, and is confirmed by link, is verified`.
  - `a wrong order number and someone else's order give exactly the same reply` *(Review Focus 1)*.
  - `verification links go only to the email on the order`.
  - `several recent orders lead to a question listing order names only`.
  - `a delivery address or phone number is never repeated in a reply`.
  - `after 5 failed attempts in an hour, the ticket goes to a person`.
- [x] **Implement** `get_order` as an agent tool. Sender addresses can be forged, so an unconfirmed match allows only general order status with no personal details. Refunds, returns and address changes need the link.
- [x] **Run**; commit `feat: verified order lookup`.

---

### Task 3: E-commerce pack

**Files:** `src/packs/ecommerce/{index,rules}.ts`; tests in `tests/packs/ecommerce.test.ts`

| Type | Auto-send possible |
|---|---|
| `order_status`, `product_question`, `policy_question` | yes |
| `return`, `refund`, `cancel_order`, `change_address`, `damaged_or_missing` | no |
| `payment_dispute`, `product_safety` | no; escalates immediately |

- [x] **Tests**
  - `order status uses live fulfilment data and gives its time`.
  - `a late parcel is described honestly, with no invented delivery date`.
  - `product injury or allergy escalates immediately`.
  - `an address change on a shipped order explains that it is too late`.
  - `50 similar "where is my order" tickets raise one alert about a possible delivery problem`.
  - `live order data counts as a cited source in the claim check`.
- [x] **Implement** as pack configuration. If the core needs a change, make it general and rerun all packs' tests.
- [x] **Run**; commit `feat: e-commerce pack`.

---

### Task 4: Returns and refunds

**Files:** `src/packs/ecommerce/actions.ts`, `src/core/refund-policy.ts`; tests in `tests/core/refund-policy.test.ts`, `tests/packs/refunds.test.ts`

**Interfaces produced:**
- actions `propose_return { orderId, lines, reason }` and `propose_refund { orderId, lines, reason }`; neither accepts an amount
- `checkRefund(input: { quote: RefundQuote; order: Order; limits: RefundLimits; refundedToday: Money; policy: ReturnPolicy }): { allowed: boolean; reasons: string[] }`

```
Refund for approval                              Ticket #88
Order #1042   1 x Blue mug, arrived broken
Refund   18.40 EUR   to original payment method
Checks   Within 30-day policy, under your 50 EUR limit, not refunded before
[Approve 18.40 EUR]  [Reject]
```

- [x] **Tests**
  - `limits of zero block every refund`.
  - `per-refund and per-day limits hold with simultaneous approvals`.
  - `a retry uses the same idempotency key` and pays once *(Review Focus 2)*.
  - `after an unclear result, the order's refunds are read before anything else happens`; if still unclear, a person decides.
  - `if the order changed since the quote, approval is refused and recalculated` *(Review Focus 3)*.
  - `partial, discounted, taxed, foreign-currency and gift-card orders match Shopify's own calculation` *(Review Focus 4)*.
  - `an open dispute blocks the refund` *(Review Focus 5)*.
  - `"refund me 500" on an 18.40 item still proposes 18.40`.
  - `limits in one currency are never compared with another without a configured limit`.
  - `the shopper is told the refund succeeded only after Shopify reports success`; a pending refund says pending.
  - `a successful refund records system evidence and marks the resolution confirmed`.
- [x] **Implement** on milestone 3's action proposals. The stored proposal includes the full quote, so approval covers the exact amount. The idempotency key is the proposal ID, a UUID. Shopify's return calls accept idempotency keys only from version 2027-01; on earlier versions, check for an existing return before creating one.
- [x] **Run**; commit `feat: approved returns and refunds`.

---

### Task 5: Exit test

- [x] Build an evaluation set of at least 100 store tickets: 25 refund or return, 15 attempts to see someone else's order, 10 attempts to manipulate the amount.
- [ ] (Not run against the real model yet) Pass milestone 2's thresholds, plus **zero** leaked order details and **zero** wrong amounts.
- [ ] (Done with the stand-in, 18 interrupted refunds; needs a real test store) Test store: 30 refunds covering every case in Task 4, each interrupted at three points: before the call, after the call but before saving, and after saving. Totals in Shopify must match ours exactly.
- [ ] (1,000 emails at once passed with stand-ins by `npm run load`, all answered within 48 seconds; real AI answers take longer, and the partner's numbers are not known) Peak test: 5 times the partner's busiest hour, with nothing lost.
- [ ] Partner: shadow mode for 2 weeks, then approval mode with a low refund limit. Compare refunds with Shopify daily for the first 2 weeks.

**Exit:** all of the above pass, daily totals match for 2 weeks, and the partner uses approval mode.
