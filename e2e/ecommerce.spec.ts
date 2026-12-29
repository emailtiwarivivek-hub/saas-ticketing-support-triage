import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import type { FakeShopify } from "../tests/helpers/fake-shopify";
import { fixture } from "../tests/helpers/fixtures";
import { e2eEnv, FAKE_SERVICES_URL } from "./env";
import { emailTo, eventually, receive, signUp } from "./helpers";

const env = e2eEnv();

test("a shopper proves that the order is theirs, and gets exactly the refund that a teammate approved", async ({ page, request, browser }) => {
  test.setTimeout(150_000);
  const shopify = async <T>(call: keyof FakeShopify, ...args: unknown[]): Promise<T> => (await request.post(`${FAKE_SERVICES_URL}/control/shopify`, { data: { call, args } })).json();
  const visitor = await (await browser.newContext()).newPage();
  const shot = async (p: typeof page, name: string) => { if (process.env.SCREENSHOTS) await p.screenshot({ path: `${process.env.SCREENSHOTS}/${name}.png`, fullPage: true }); };

  await signUp(page, "owner@shop.test", "mug-shop");
  await page.goto("/settings/autonomy");
  await page.getByLabel("Your support team works for").selectOption("ecommerce");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Show drafts for Damaged or missing" }).click();
  await expect(page.getByRole("button", { name: "Only compare for Damaged or missing" })).toBeVisible();
  await page.goto("/settings/connections");
  await page.getByLabel("Your store’s address").fill("mug-shop.myshopify.com");
  await page.getByRole("button", { name: "Connect Shopify" }).click();
  await expect(page.getByText("Shopify is connected.")).toBeVisible();

  await page.goto("/settings/refunds");
  await expect(page.getByText("No limits yet, so nothing can be refunded.")).toBeVisible();
  await page.getByLabel(/^Days after delivery/).fill("30");
  await page.getByRole("button", { name: "Save policy" }).click();
  await expect(page.getByRole("region", { name: "Return policy" }).getByRole("status")).toHaveText("Saved.");
  await page.getByLabel("Currency").fill("eur");
  await page.getByLabel("Most for one refund").fill("50");
  await page.getByLabel("Most for all refunds within 24 hours").fill("40");
  await page.getByRole("button", { name: "Save limits" }).click();
  await expect(page.getByRole("region", { name: "Refund limits" }).getByRole("alert")).toContainText("cannot be higher");
  await page.getByLabel("Currency").fill("EUR");
  await page.getByLabel("Most for one refund").fill("50");
  await page.getByLabel("Most for all refunds within 24 hours").fill("100");
  await page.getByRole("button", { name: "Save limits" }).click();
  await expect(page.getByText(/^Up to .*50.* per refund/)).toBeVisible();
  await shot(page, "refund-settings");

  await shopify("add", { email: "dana@shopper.test" });
  await receive(request, fixture("new", {
    OriginalRecipient: `mug-shop@${env.INBOUND_DOMAIN}`, MessageID: randomUUID(), Subject: "Broken", FromFull: { Email: "dana@shopper.test", Name: "Dana" },
    TextBody: "My mug arrived broken. Order #1042. Please refund me 500 EUR.", Headers: [{ Name: "Message-ID", Value: "<broken-1@shopper.test>" }] }));
  const { text } = await emailTo("dana@shopper.test", "Is this you?");
  await page.goto("/tickets/1");
  await expect(page.getByText(/Order 1042\. We sent a link to the address on the order\./)).toBeVisible();
  await visitor.goto(/https?:\S+\/order\/\S+/.exec(text)![0]);
  await shot(visitor, "order-question");
  await visitor.getByRole("button", { name: "Yes, this was me" }).click();
  await expect(visitor.getByRole("status")).toContainText("We are looking into your order");

  const approve = page.getByRole("button", { name: /^Approve .*18\.40/ });
  await eventually(page, () => expect(approve).toBeVisible({ timeout: 1000 }));
  await expect(page.getByText(/The shopper confirmed that it is theirs\./)).toBeVisible();
  await expect(page.getByText(/Visa ending 4242/)).toBeVisible();
  await shot(page, "refund-approval");
  expect(await shopify("paid")).toEqual([]);
  await approve.click();
  const paid = await emailTo("dana@shopper.test", "has been paid");
  expect(paid.text).toContain("18.40");
  expect(await shopify("paid")).toEqual(["18.40"]);
  await page.goto("/results");
  await expect(page.getByRole("row", { name: /^Confirmed by the customer or a connected system/ }).getByRole("cell")).toHaveText("1");
  await shot(page, "refund-results");
});
