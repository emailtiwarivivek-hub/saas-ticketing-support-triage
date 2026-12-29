import { expect, test, type Page } from "@playwright/test";
import { createHmac, randomUUID } from "node:crypto";
import { Client } from "pg";
import { fixture } from "../tests/helpers/fixtures";
import { APP_URL, e2eEnv, FAKE_LINEAR_URL } from "./env";
import { WORKSPACE } from "./fake-linear";
import { emailTo, eventually, receive, signUp } from "./helpers";

const env = e2eEnv();
const shot = async (page: Page, name: string) => {
  if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/${name}.png`, fullPage: true });
};

test("three reports of one bug become one issue, and each customer's answer is counted", async ({ page, request, browser }) => {
  test.setTimeout(150_000);
  await signUp(page, "owner@loop.test", "loop");

  await page.route("https://linear.app/oauth/authorize**", (route) => {
    const state = new URL(route.request().url()).searchParams.get("state");
    return route.fulfill({ contentType: "text/html", body: `<script>location.replace("${APP_URL}/api/oauth/linear/callback?code=c&state=${state}")</script>` });
  });
  await page.goto("/settings/connections");
  await page.getByRole("button", { name: "Connect Linear" }).click();
  await expect(page.getByText("Linear is connected.")).toBeVisible();
  await shot(page, "connections");

  const card = page.getByRole("region", { name: "Suggested action" });
  for (const [i, name] of ["Ann", "Bob", "Cy"].entries()) {
    const id = `<loop-${i}@customer.test>`;
    await receive(request, fixture("new", {
      OriginalRecipient: `loop@${env.INBOUND_DOMAIN}`, MessageID: randomUUID(), Subject: `Trouble for ${name}`,
      FromFull: { Email: `${name.toLowerCase()}@customer${i}.test`, Name: name }, TextBody: `The import crashes for ${name}.`,
      Headers: [{ Name: "Message-ID", Value: id }] }));
    await page.goto(`/tickets/${i + 1}`);
    await eventually(page, () => expect(card).toBeVisible({ timeout: 1000 }));
    await expect(card).toContainText(i ? "Link this ticket to ENG-1" : "Create the issue: Import crashes on large files");
    if (i < 2) await shot(page, `proposal-${i}`);
    await card.getByRole("button", { name: "Approve" }).click();
    await eventually(page, () => expect(page.getByRole("link", { name: /ENG-1/ })).toBeVisible({ timeout: 1000 }));
  }
  expect(await (await request.get(`${FAKE_LINEAR_URL}/issues`)).json()).toHaveLength(1);

  // Linear reports that the issue is done. Nobody is told until a teammate confirms the release.
  const [issue] = await (await request.post(`${FAKE_LINEAR_URL}/complete`)).json();
  const body = JSON.stringify({ type: "Issue", action: "update", organizationId: WORKSPACE, webhookTimestamp: Date.now(), data: { id: issue.id } });
  const response = await request.post("/api/webhooks/linear", { data: Buffer.from(body), headers: {
    "content-type": "application/json", "linear-delivery": randomUUID(),
    "linear-signature": createHmac("sha256", env.LINEAR_WEBHOOK_SECRET).update(body).digest("hex") } });
  expect(response.status()).toBe(200);
  await page.goto("/fixes");
  await eventually(page, () => expect(page.getByRole("region", { name: "ENG-1" })).toBeVisible({ timeout: 1000 }));
  await page.getByLabel(/^What changed/).fill("Large files now import without problems.");
  await page.getByRole("button", { name: "Review 3 messages" }).click();
  await expect(page.getByText("Hi Bob,")).toBeVisible();
  await shot(page, "fixes");
  await page.getByRole("button", { name: "The fix is live. Send 3 messages" }).click();
  await expect(page.getByText("Nothing to announce.")).toBeVisible();

  const visitor = await (await browser.newContext()).newPage();
  const answer = async (to: string, button: string, thanks: string) => {
    const { text } = await emailTo(to);
    expect(text).toContain("Large files now import without problems.");
    await visitor.goto(/https?:\S+\/resolved\/\S+/.exec(text)![0]);
    await expect(visitor.getByRole("heading", { name: "Did this solve your problem?" })).toBeVisible();
    await shot(visitor, "question");
    await visitor.getByRole("button", { name: button }).click();
    await expect(visitor.getByRole("status")).toContainText(thanks);
  };
  await answer("ann@customer0.test", "Yes, it is solved", "We are glad it is solved");
  await answer("bob@customer1.test", "No, I still need help", "We have opened your request again");
  await emailTo("cy@customer2.test");

  // Seven days pass for Cy, who stays silent.
  const db = new Client({ connectionString: env.SYSTEM_DATABASE_URL });
  await db.connect();
  const moved = await db.query("update pgboss.job set start_after = now() where name = 'settle-resolution' and state = 'created'");
  await db.end();
  expect(moved.rowCount).toBe(3);

  await page.goto("/results");
  const count = (name: string) => page.getByRole("row", { name: new RegExp(`^${name}`) }).getByRole("cell");
  await eventually(page, () => expect(count("No answer from the customer")).toHaveText("1", { timeout: 1000 }));
  await expect(count("Confirmed by the customer")).toHaveText("1");
  await expect(count("Came back")).toHaveText("1");
  await expect(page.getByText("33%").first()).toBeVisible();
  await shot(page, "results");
  await page.goto("/tickets/2");
  await expect(page.getByLabel("Status")).toHaveValue("open");
  await shot(page, "reopened");
});
