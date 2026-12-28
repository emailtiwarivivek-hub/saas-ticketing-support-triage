import { expect, test } from "@playwright/test";
import { fixture } from "../tests/helpers/fixtures";
import { emailTo, eventually, receive, signUp } from "./helpers";

test("an email becomes a ticket, and the conversation stays on it", async ({ page, request }) => {
  await signUp(page, "owner@acme.test", "acme");

  await receive(request, fixture("new"));
  const link = page.getByRole("link", { name: "#1 Export fails for large files" });
  await eventually(page, () => expect(link).toBeVisible({ timeout: 1000 }));
  await link.click();

  await page.getByLabel("The customer receives this by email").fill("Exports are limited to 50,000 rows.");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Exports are limited" })).toBeVisible();
  await expect(page.getByLabel("Status")).toHaveValue("pending");
  const sent = await emailTo("dana@x.com");
  expect(sent).toMatchObject({ subject: "Re: Export fails for large files", text: "Exports are limited to 50,000 rows." });
  await eventually(page, () => expect(page.getByText("Sent", { exact: true })).toBeVisible({ timeout: 1000 }));

  await receive(request, fixture("reply", { OriginalRecipient: sent.replyTo }));
  const messages = page.getByRole("list", { name: "Conversation" }).getByRole("listitem");
  await eventually(page, () => expect(messages).toHaveCount(3, { timeout: 1000 }));
  await expect(messages).toContainText(["The export stops", "Exports are limited", "It still fails."]);
  await expect(page.getByLabel("Status")).toHaveValue("open");
});
