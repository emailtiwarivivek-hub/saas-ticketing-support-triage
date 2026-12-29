import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { fixture } from "../tests/helpers/fixtures";
import { e2eEnv } from "./env";
import { eventually, receive, signUp } from "./helpers";

test("an admin marks a company as VIP, and its next ticket goes to a person", async ({ page, request }) => {
  await signUp(page, "owner@firms.test", "firms");
  await page.getByRole("link", { name: "Companies" }).click();
  await page.getByLabel("Name").fill("Big Co");
  await page.getByLabel("Email domain").fill("gmail.com");
  await page.getByRole("button", { name: "Save company" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText("Anyone can have an address at gmail.com");
  await page.getByLabel("Name").fill("Big Co");
  await page.getByLabel("Email domain").fill("@BigCo.test");
  await page.getByLabel(/^VIP/).check();
  await page.getByRole("button", { name: "Save company" }).click();
  await expect(page.getByText("bigco.test. 0 people have written.")).toBeVisible();
  if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/companies.png`, fullPage: true });

  await receive(request, fixture("new", { OriginalRecipient: `firms@${e2eEnv().INBOUND_DOMAIN}`, MessageID: randomUUID(), Subject: "Export", FromFull: { Email: "kim@bigco.test", Name: "Kim" },
    TextBody: "How do I export?", Headers: [{ Name: "Message-ID", Value: "<vip-1@bigco.test>" }] }));
  await expect(async () => { await page.goto("/tickets/1"); await expect(page.getByText(/VIP customer/)).toBeVisible({ timeout: 1000 }); }).toPass({ timeout: 25_000 });
  await page.goto("/settings/companies");
  await eventually(page, () => expect(page.getByText("bigco.test. 1 person has written.")).toBeVisible({ timeout: 1000 }));
});
