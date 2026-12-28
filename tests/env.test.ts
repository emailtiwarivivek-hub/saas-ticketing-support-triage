import { randomBytes } from "node:crypto";
import { schema } from "../src/env";
import { testEnv } from "./helpers/env";

const ok = (change: Record<string, string>) => schema.safeParse({ ...testEnv("support_test_1"), ...change }).success;
const own = {
  APP_URL: "https://desk.example.com", BETTER_AUTH_SECRET: "x".repeat(32), POSTMARK_WEBHOOK_PASSWORD: "y".repeat(16), CREDENTIALS_KEYS: randomBytes(32).toString("base64"),
  APP_DATABASE_URL: "postgres://support_app:own@db/support", SYSTEM_DATABASE_URL: "postgres://support_system:own@db/support" };

test("the public example secrets work on localhost only", () => {
  expect(ok({})).toBe(true);
  expect(ok(own)).toBe(true);
  const example = testEnv("support_test_1");
  for (const key of Object.keys(own).filter((k) => k !== "APP_URL")) expect(ok({ ...own, [key]: example[key] }), key).toBe(false);
  expect(ok({ ...own, CREDENTIALS_KEYS: `${example.CREDENTIALS_KEYS},${own.CREDENTIALS_KEYS}` })).toBe(false);
});
