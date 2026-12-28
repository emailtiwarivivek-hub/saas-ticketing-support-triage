import { expect, test } from "@playwright/test";
import { emailTo, eventually, signUp } from "./helpers";
import { AI_NOTICE } from "../src/core/ai-notice";

test("knowledge and the contact form lead to a cited draft that a person sends", async ({ page, browser }) => {
  await signUp(page, "owner@agent.test", "agent");
  // New organisations only compare drafts until an admin turns them on.
  await page.getByRole("link", { name: "AI", exact: true }).click();
  await page.getByRole("button", { name: "Show drafts for How-to" }).click();
  await expect(page.getByRole("button", { name: "Only compare for How-to" })).toBeVisible();
  if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/ai.png`, fullPage: true });
  await page.getByRole("link", { name: "Knowledge" }).click();
  await page.getByLabel(/^File/).setInputFiles({ name: "help.md", mimeType: "text/markdown", buffer: Buffer.from("# Limits\nCSV exports stop at 50,000 rows.") });
  await page.getByRole("button", { name: "Upload" }).click();
  await eventually(page, () => expect(page.getByText("Ready")).toBeVisible({ timeout: 1000 }));

  const visitor = await (await browser.newContext()).newPage();
  const write = async (subject: string, text: string) => {
    await visitor.goto("/form/agent");
    await visitor.getByLabel("Your name").fill("Dana");
    await visitor.getByLabel("Email").fill("dana@agent-customer.test");
    await visitor.getByLabel("Subject").fill(subject);
    await visitor.getByLabel("Message", { exact: true }).fill(text);
    await visitor.getByRole("button", { name: "Send" }).click();
    await expect(visitor.getByText("We will reply by email")).toBeVisible();
  };
  await write("Export stops", "Why does my export stop early?");
  await page.goto("/inbox");
  await eventually(page, () => expect(page.getByRole("link", { name: "#1 Export stops" })).toBeVisible({ timeout: 1000 }));
  await page.getByRole("link", { name: "#1 Export stops" }).click();
  await expect(page.getByRole("heading", { name: "#1 Export stops" })).toBeVisible();

  const draft = page.getByRole("region", { name: "Suggested reply" });
  await eventually(page, () => expect(draft).toBeVisible({ timeout: 1000 }));
  await expect(draft).toContainText("Based on 1 source");
  await expect(draft).toContainText("exports stop at 50,000 rows. [1]");
  await draft.getByText("[1] Limits").click();
  await expect(draft).toContainText("CSV exports stop at 50,000 rows.");
  await expect(page.getByRole("combobox", { name: /^Type/ })).toHaveValue("how_to");
  if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/draft.png`, fullPage: true });

  // Using a draft fills the editor; it does not send.
  await draft.getByRole("button", { name: "Use reply" }).click();
  const editor = page.getByLabel("The customer receives this by email");
  await expect(editor).toHaveValue("Hi Dana, exports stop at 50,000 rows.");
  await expect(draft).toBeHidden();
  await expect(page.getByRole("list", { name: "Conversation" }).getByRole("listitem")).toHaveCount(1);
  await editor.fill("Hi Dana, exports stop at 50,000 rows. Sam");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByRole("list", { name: "Conversation" }).getByRole("listitem")).toHaveCount(2);
  expect((await emailTo("dana@agent-customer.test")).text).toBe(`Hi Dana, exports stop at 50,000 rows. Sam\n\n${AI_NOTICE}`);

  await write("Exports again", "This is hopeless. I want to speak to a person.");
  await page.goto("/inbox");
  await eventually(page, () => expect(page.getByRole("link", { name: "#2 Exports again" })).toBeVisible({ timeout: 1000 }));
  await page.getByRole("link", { name: "#2 Exports again" }).click();
  await expect(page.getByRole("heading", { name: "#2 Exports again" })).toBeVisible();
  const handoff = page.getByRole("region", { name: "For you to handle" });
  await eventually(page, () => expect(handoff).toContainText("Offer a call.", { timeout: 1000 }));
  await expect(handoff).toContainText("asked for a person");
  await expect(draft).toHaveCount(0);
  await expect(page.getByLabel("Priority")).toHaveValue("high");
  if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/brief.png`, fullPage: true });
});
