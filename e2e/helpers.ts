import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { readdirSync, readFileSync } from "node:fs";
import type { OutgoingEmail } from "../src/email/mailer";
import { e2eEnv } from "./env";

const env = e2eEnv();
const started = Date.now();

/** Waits for the newest email this run sent to `to`, with `containing` in its subject or text. */
export async function emailTo(to: string, containing = ""): Promise<OutgoingEmail> {
  let found: OutgoingEmail | undefined;
  await expect(() => {
    found = readdirSync(".outbox").sort().filter((f) => Number(f.split("-")[0]) >= started)
      .map((f) => JSON.parse(readFileSync(`.outbox/${f}`, "utf8")) as OutgoingEmail).findLast((m) => m.to === to && `${m.subject}\n${m.text}`.includes(containing));
    expect(found).toBeDefined();
  }).toPass({ timeout: 20_000 });
  return found!;
}

export async function signUp(page: Page, email: string, slug: string) {
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill("Sam");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct horse battery");
  // The app allows three sign-ups per 10 seconds, and the tests can be faster than that.
  const limited = page.getByText("Too many requests"), done = page.getByText("Check your email");
  await expect(async () => {
    await page.getByRole("button", { name: "Create account" }).click({ timeout: 1000 });
    await expect(done.or(limited)).toBeVisible();
    await expect(done).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 25_000, intervals: [3000] });
  await page.goto(/https?:\S+/.exec((await emailTo(email)).text)![0]);
  await page.getByLabel("Organisation name").fill(slug);
  await page.getByLabel("Support address").fill(slug);
  await page.getByRole("button", { name: "Create organisation" }).click();
  await expect(page.getByText(`${slug}@${env.INBOUND_DOMAIN}`)).toBeVisible();
}

export async function receive(request: APIRequestContext, payload: unknown) {
  const credentials = Buffer.from(`${env.POSTMARK_WEBHOOK_USER}:${env.POSTMARK_WEBHOOK_PASSWORD}`).toString("base64");
  const response = await request.post("/api/webhooks/postmark", { data: payload, headers: { authorization: `Basic ${credentials}` } });
  expect(response.status()).toBe(200);
}

/** Reloads until `check` passes, since the worker runs in the background. */
export const eventually = (page: Page, check: () => Promise<void>) =>
  expect(async () => { await page.reload(); await check(); }).toPass({ timeout: 25_000 });
