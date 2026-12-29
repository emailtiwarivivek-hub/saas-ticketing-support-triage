import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { fixture } from "../tests/helpers/fixtures";
import { e2eEnv } from "./env";
import { emailTo, eventually, receive, signUp } from "./helpers";

const env = e2eEnv();
const STAFF = `email,name,department,manager_email
eve@it.test,Eve,Sales,max@it.test
max@it.test,Max,Sales,cleo@it.test
cleo@it.test,Cleo,,`;

test("access is confirmed by the employee, approved by the manager, set up by IT, and counted once it works", async ({ page, request, browser }) => {
  test.setTimeout(180_000);
  const shot = async (p: Page, name: string) => { if (process.env.SCREENSHOTS) await p.screenshot({ path: `${process.env.SCREENSHOTS}/${name}.png`, fullPage: true }); };
  await signUp(page, "owner@it.test", "it-desk");
  await page.goto("/settings/autonomy");
  await page.getByLabel("Your support team works for").selectOption("internal-it");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Show drafts for Access request" }).click();
  await expect(page.getByRole("button", { name: "Only compare for Access request" })).toBeVisible();

  const upload = async (csv: string) => {
    await page.goto("/settings/employees");
    await page.getByLabel(/^CSV file/).setInputFiles({ name: "staff.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  };
  await upload(STAFF.replace("max@it.test\n", "nobody@it.test\n"));
  await expect(page.getByRole("region", { name: "Upload the list" }).getByRole("alert")).toContainText("Row 2");
  await upload(STAFF);
  await expect(page.getByText("This will add 3, change 0 and mark 0 as left.")).toBeVisible();
  await shot(page, "employees");
  await page.getByRole("button", { name: "Save this list" }).click();
  await expect(page.getByText("3 active.")).toBeVisible();
  await page.goto("/settings/systems");
  await page.getByLabel("Name", { exact: true }).fill("Wiki");
  await page.getByLabel(/^Access levels/).fill("Read, Edit");
  await page.getByRole("button", { name: "Save system" }).click();
  await expect(page.getByText("Access levels: Read, Edit. No owner.")).toBeVisible();
  await shot(page, "systems");

  const visitor = await (await browser.newContext()).newPage();
  const panel = page.getByRole("region", { name: "Access request" });
  /** Eve asks by email and confirms it was Eve. */
  const ask = async (n: number) => {
    await receive(request, fixture("new", {
      OriginalRecipient: `it-desk@${env.INBOUND_DOMAIN}`, MessageID: randomUUID(), Subject: `Wiki ${n}`, FromFull: { Email: "eve@it.test", Name: "Eve" },
      TextBody: "Please give me access to the wiki. I write our onboarding pages.", Headers: [{ Name: "Message-ID", Value: `<wiki-${n}@it.test>` }] }));
    const { text } = await emailTo("eve@it.test", `Wiki ${n}`);
    await visitor.goto(/https?:\S+\/confirm\/\S+/.exec(text)![0]);
    await expect(visitor.getByText("System: Wiki")).toBeVisible();
    await shot(visitor, "confirm");
    await visitor.getByRole("button", { name: "Yes, ask for approval" }).click();
    await expect(visitor.getByRole("status")).toContainText("We now ask the people who must approve it");
    await page.goto(`/tickets/${n}`);
  };
  let used = "";
  /** The approver gets a link and, separately, a code. */
  const decide = async (approver: string, button: "Approve" | "Refuse", comment = "") => {
    let link = "";
    await expect(async () => {
      link = /https?:\S+\/approve\/\S+/.exec((await emailTo(approver, "asks for access")).text)![0];
      expect(link).not.toBe(used);
    }).toPass({ timeout: 20_000 });
    used = link;
    await visitor.goto(link);
    await expect(visitor.getByText("Eve (eve@it.test) asks for:")).toBeVisible();
    await visitor.getByRole("button", { name: "Send me a code" }).click();
    await visitor.getByLabel("Code from the email").fill("000 000");
    await visitor.getByRole("button", { name: button }).click();
    await expect(visitor.locator("main").getByRole("alert")).toContainText("This code is wrong");
    await shot(visitor, "approve");
    let code = "";
    await expect(async () => {
      code = /^\d{6}/.exec((await emailTo(approver, "This code works")).text)![0];
      await visitor.getByLabel("Code from the email").fill(code);
      await visitor.getByLabel(/^Comment for IT/).fill(comment);
      await visitor.getByRole("button", { name: button }).click();
      await expect(visitor.getByRole("status")).toContainText(button === "Approve" ? "You approved" : "You refused", { timeout: 3000 });
    }).toPass({ timeout: 25_000 });
  };

  await ask(1);
  await decide("max@it.test", "Approve");
  await eventually(page, () => expect(panel.getByRole("status")).toContainText("Approved.", { timeout: 1000 }));
  await expect(page.getByText("The employee confirmed that this is from them.")).toBeVisible();
  await shot(page, "access-approved");
  await panel.getByLabel(/^Note/).fill("Group wiki-editors");
  await panel.getByRole("button", { name: "The access is set up" }).click();
  await expect(panel.getByRole("status")).toContainText("Set up.");
  const { text } = await emailTo("eve@it.test", "is ready");
  await visitor.goto(/https?:\S+\/resolved\/\S+/.exec(text)![0]);
  await visitor.getByRole("button", { name: "Yes, it is solved" }).click();
  await expect(visitor.getByRole("status")).toContainText("We are glad it is solved");
  await page.goto("/results");
  await expect(page.getByRole("row", { name: /^Confirmed by the customer/ }).getByRole("cell")).toHaveText("1");

  // Refused: Eve hears it politely, and only IT sees the comment.
  await ask(2);
  await decide("max@it.test", "Refuse", "Eve moves to another team");
  await eventually(page, () => expect(panel).toContainText("Comment: Eve moves to another team", { timeout: 1000 }));
  await expect(panel.getByRole("status")).toContainText("Refused.");
  expect((await emailTo("eve@it.test", "was not approved")).text).not.toContain("another team");

  // The approver leaves before deciding: IT chooses another one.
  await ask(3);
  await eventually(page, () => expect(panel.getByRole("status")).toContainText("Waiting for approval.", { timeout: 1000 }));
  await upload(STAFF.replace(/max@it.test,.*\n/, "").replace("max@it.test", ""));
  await page.getByLabel(/^More than one in five/).check();
  await page.getByRole("button", { name: "Save this list" }).click();
  await expect(page.getByText("2 active, 1 who left.")).toBeVisible();
  await page.goto("/tickets/3");
  await expect(panel.getByRole("status")).toContainText("has left");
  await shot(page, "access-no-approver");
  await panel.getByLabel(/^Email address of the employee/).fill("eve@it.test");
  await panel.getByRole("button", { name: "Ask for approval" }).click();
  await expect(panel.getByRole("alert")).toContainText("own request");
  await panel.getByLabel(/^Email address of the employee/).fill("cleo@it.test");
  await panel.getByRole("button", { name: "Ask for approval" }).click();
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await decide("cleo@it.test", "Approve");
  await eventually(page, () => expect(panel.getByRole("status")).toContainText("Approved.", { timeout: 1000 }));
});
