import { expect, test } from "@playwright/test";
import { fixture } from "../tests/helpers/fixtures";
import { eventually, receive, signUp } from "./helpers";

test("a second organisation cannot see the first one's tickets", async ({ browser, request }) => {
  const first = await (await browser.newContext()).newPage();
  const second = await (await browser.newContext()).newPage();
  await signUp(first, "owner@first.test", "first");
  await receive(request, fixture("new", { MessageID: "iso-1", OriginalRecipient: "first@inbound.localhost" }));
  await eventually(first, () => expect(first.getByRole("link", { name: /^#1 / })).toBeVisible({ timeout: 1000 }));

  await signUp(second, "owner@second.test", "second");
  await expect(second.getByText("No tickets here.")).toBeVisible();
  expect((await second.goto("/tickets/1"))?.status()).toBe(404);
  await expect(second.getByText("Export fails")).toHaveCount(0);
});
