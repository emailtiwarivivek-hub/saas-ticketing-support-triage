import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fixture } from "../tests/helpers/fixtures";
import { e2eEnv } from "./env";
import { eventually, receive, signUp } from "./helpers";

test("an owner exports the data, erases a customer, and deletes the organisation", async ({ page, request }) => {
  await signUp(page, "owner@data.test", "data");
  await receive(request, fixture("new", { OriginalRecipient: `data@${e2eEnv().INBOUND_DOMAIN}`, MessageID: "data-1" }));
  await eventually(page, () => expect(page.getByRole("link", { name: /^#1 / })).toBeVisible({ timeout: 1000 }));

  await page.getByRole("link", { name: "Data", exact: true }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download all data" }).click();
  expect(readFileSync(await (await download).path(), "utf8")).toContain("dana@x.com");

  await page.getByLabel("Customer's email address").fill("dana@x.com");
  await page.getByRole("button", { name: "Find" }).click();
  await expect(page.getByText("1 ticket. This cannot be undone.")).toBeVisible();
  if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/data.png`, fullPage: true });
  await page.getByRole("button", { name: "Erase this customer" }).click();
  await expect(page.getByText("Erased the customer and the text of 1 ticket.")).toBeVisible();
  await page.goto("/inbox");
  await expect(page.getByText("No tickets here.")).toBeVisible();

  await page.goto("/settings/data");
  await page.getByText("Delete this organisation").click();
  await page.getByLabel(/^Type data to confirm/).fill("data");
  await page.getByRole("button", { name: "Delete data for good" }).click();
  await expect(page).toHaveURL(/sign-in/);
});
