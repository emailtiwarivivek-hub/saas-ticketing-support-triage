import { expect, test } from "@playwright/test";
import { e2eEnv } from "./env";
import { code } from "../tests/helpers/totp";
import { eventually, signUp } from "./helpers";

test("a ticket type earns automatic replies, and a teammate stops one before it goes out", async ({ page, browser }) => {
  await signUp(page, "owner@auto.test", "auto");
  const shot = async (name: string) => { if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/${name}.png`, fullPage: true }); };
  await page.goto("/settings/autonomy");
  await page.getByRole("button", { name: "Show drafts for How-to" }).click();
  await expect(page.getByRole("button", { name: "Only compare for How-to" })).toBeVisible();
  await expect(page.getByText("50 more reviewed drafts").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Send automatically for How-to" })).toHaveCount(0);

  // Fifty good reviews, written straight into the browser-test database.
  Object.assign(process.env, e2eEnv());
  const { earn } = await import("../tests/helpers/autonomy");
  const { findOrgBySlug } = await import("../src/auth/orgs");
  await earn((await findOrgBySlug("auto"))!.id, 50);
  await page.reload();
  await shot("auto-earned");
  await expect(page.getByRole("button", { name: "Send automatically for How-to" })).toHaveCount(0);
  await page.getByRole("link", { name: "turn on two-step sign-in" }).first().click();
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByRole("button", { name: "Set up" }).click();
  const key = (await page.getByTestId("key").textContent())!;
  const backup = (await page.getByRole("list", { name: "Backup codes" }).getByRole("listitem").first().textContent())!;
  await shot("two-step-setup");
  await page.getByLabel("Code from your authenticator app").fill(await code(key));
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByText("Two-step sign-in is on.")).toBeVisible();
  await shot("two-step-on");

  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByLabel("Email").fill("owner@auto.test");
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByLabel("Code from your authenticator app")).toBeVisible();
  await shot("two-step-sign-in");
  await page.getByRole("button", { name: "Use a backup code" }).click();
  await page.getByLabel("Backup code").fill(backup);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(/\/inbox/);
  await page.goto("/settings/autonomy");
  await page.getByRole("button", { name: "Send automatically for How-to" }).click();
  await expect(page.getByRole("button", { name: "Stop all automatic replies" })).toBeVisible();
  await shot("auto-on");

  await page.goto("/knowledge");
  await page.getByLabel(/^File/).setInputFiles({ name: "help.md", mimeType: "text/markdown", buffer: Buffer.from("# Limits\nCSV exports stop at 50,000 rows.") });
  await page.getByRole("button", { name: "Upload" }).click();
  await eventually(page, () => expect(page.getByText("Ready")).toBeVisible({ timeout: 1000 }));
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto("/form/auto");
  await visitor.getByLabel("Your name").fill("Dana");
  await visitor.getByLabel("Email").fill("dana@auto-customer.test");
  await visitor.getByLabel("Subject").fill("Export stops");
  await visitor.getByLabel("Message", { exact: true }).fill("Why does my export stop early?");
  await visitor.getByRole("button", { name: "Send" }).click();
  await expect(visitor.getByText("We will reply by email")).toBeVisible();

  await page.goto("/tickets/51");
  const draft = page.getByRole("region", { name: "Suggested reply" });
  await eventually(page, () => expect(draft).toBeVisible({ timeout: 1000 }));
  await expect(draft.getByText(/Sending in 1:\d\d/)).toBeVisible();
  await shot("auto-waiting");
  await draft.getByRole("button", { name: "Stop" }).click();
  await expect(draft.getByText(/Sending/)).toHaveCount(0);
  await expect(draft.getByRole("button", { name: "Use reply" })).toBeVisible();

  // Editing a waiting reply stops it too.
  await visitor.goto("/form/auto");
  await visitor.getByLabel("Your name").fill("Lee");
  await visitor.getByLabel("Email").fill("lee@auto-customer.test");
  await visitor.getByLabel("Subject").fill("Export stops too");
  await visitor.getByLabel("Message", { exact: true }).fill("Why does my export stop early?");
  await visitor.getByRole("button", { name: "Send" }).click();
  await expect(visitor.getByText("We will reply by email")).toBeVisible();
  await page.goto("/tickets/52");
  await eventually(page, () => expect(draft.getByText(/Sending in/)).toBeVisible({ timeout: 2000 }));
  await draft.getByRole("button", { name: "Use reply" }).click();
  await expect(page.locator("#reply-text")).toHaveValue(/50,000 rows/);
  await eventually(page, async () => {
    await expect(draft).toBeVisible({ timeout: 1000 });
    await expect(draft.getByText(/Sending/)).toHaveCount(0);
  });

  await page.goto("/results/drafts");
  const review = page.getByRole("region", { name: "Ticket 51" });
  await review.getByLabel("The AI draft was").selectOption("Good as it is");
  // Reloading before the answer would cancel the save.
  const saved = page.waitForResponse((r) => r.request().method() === "POST" && r.ok());
  await review.getByRole("button", { name: "Save review" }).click();
  await saved;
  await page.reload();
  await expect(review.getByLabel("The AI draft was")).toHaveValue("unchanged");
  await shot("auto-review");
});
