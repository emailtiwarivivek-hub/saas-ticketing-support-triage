import { expect, test } from "@playwright/test";
import { FakeZendesk } from "../tests/helpers/fake-zendesk";
import { FAKE_SERVICES_URL } from "./env";
import { eventually, signUp } from "./helpers";

test("a team keeps Zendesk: a draft appears there, the approved reply is sent there, and solving is counted here", async ({ page, request }) => {
  test.setTimeout(150_000);
  const zendesk = async <T>(call: keyof FakeZendesk, ...args: unknown[]): Promise<T> => (await request.post(`${FAKE_SERVICES_URL}/control/zendesk`, { data: { call, args } })).json();
  const signer = new FakeZendesk();
  const changed = async (id: number) => {
    const { raw, headers } = signer.event(id);
    expect((await request.post("/api/webhooks/zendesk/keeps", { data: Buffer.from(raw), headers })).status()).toBe(200);
  };
  const shot = async (name: string) => { if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/${name}.png`, fullPage: true }); };

  await signUp(page, "owner@keeps.test", "keeps");
  await zendesk("add", { subject: "Old question", status: "solved", at: new Date(Date.now() - 86_400_000) });
  await page.goto("/settings/connections");
  await page.getByLabel("Your Zendesk address").fill("evil.example.com");
  await page.getByRole("button", { name: "Connect Zendesk" }).click();
  await expect(page.getByRole("region", { name: "Zendesk" }).getByRole("alert")).toContainText("acme.zendesk.com");
  await page.getByLabel("Your Zendesk address").fill("keeps.zendesk.com");
  await page.getByRole("button", { name: "Connect Zendesk" }).click();
  await expect(page.getByText("Zendesk is connected.")).toBeVisible();
  await shot("zendesk-connection");
  await page.goto("/inbox");
  await eventually(page, () => expect(page.getByRole("link", { name: /Old question/ })).toBeVisible({ timeout: 1000 }));

  await page.goto("/settings/autonomy");
  await page.getByRole("button", { name: "Show drafts for How-to" }).click();
  await expect(page.getByRole("button", { name: "Only compare for How-to" })).toBeVisible();

  const id = await zendesk<number>("add", { subject: "Export stops" });
  await changed(id);
  await page.goto("/inbox");
  await eventually(page, () => expect(page.getByRole("link", { name: /Export stops/ })).toBeVisible({ timeout: 1000 }));
  await page.getByRole("link", { name: /Export stops/ }).click();
  await expect(page.getByRole("link", { name: "Open it there" })).toHaveAttribute("href", `https://keeps.zendesk.com/agent/tickets/${id}`);
  await expect(async () => expect(await zendesk<string[]>("bodies", id, false)).toEqual([expect.stringMatching(/^Suggested reply\.[^]*\/tickets\/\d+$/)])).toPass({ timeout: 25_000 });
  await page.getByLabel("Zendesk sends this to the customer").fill("Exports stop at 50,000 rows.");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(async () => expect(await zendesk("bodies", id, true)).toEqual(["Why does my export stop?", "Exports stop at 50,000 rows."])).toPass({ timeout: 25_000 });
  await eventually(page, () => expect(page.getByText("Sent", { exact: true })).toBeVisible({ timeout: 1000 }));
  await expect(page.getByLabel("Status")).toHaveValue("pending");
  await shot("zendesk-ticket");

  await zendesk("set", id, { status: "solved" });
  await changed(id);
  await eventually(page, () => expect(page.getByText(/^Solved\./)).toBeVisible({ timeout: 1000 }));
  await page.goto("/results?source=zendesk");
  await expect(page.getByRole("row", { name: /^Waiting for the customer/ }).getByRole("cell")).toHaveText("1");
  await zendesk("set", id, { status: "closed" });
  await changed(id);
  await page.goto("/tickets/2");
  await eventually(page, () => expect(page.getByText("closed or gone in Zendesk")).toBeVisible({ timeout: 1000 }));
  await expect(page.getByRole("button", { name: "Send reply" })).toHaveCount(0);
});
