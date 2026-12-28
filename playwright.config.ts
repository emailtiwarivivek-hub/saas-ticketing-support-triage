import { defineConfig } from "@playwright/test";
import { APP_URL, e2eEnv, FAKE_GEMINI_PORT, FAKE_LINEAR_PORT, FAKE_SERVICES_PORT } from "./e2e/env";

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  workers: 1,
  // The installed Chrome, so no browser download is needed.
  use: { channel: "chrome", baseURL: APP_URL, actionTimeout: 15_000, trace: "retain-on-failure" },
  webServer: [
    { command: "npx tsx e2e/fake-gemini.ts", port: FAKE_GEMINI_PORT },
    { command: "npx tsx e2e/fake-linear.ts", port: FAKE_LINEAR_PORT },
    { command: "npx tsx e2e/fake-services.ts", port: FAKE_SERVICES_PORT },
    { command: "npx next start -p 3101", url: `${APP_URL}/sign-in`, env: e2eEnv() },
    { command: "npx tsx src/worker/index.ts", wait: { stdout: /Worker started/ }, env: e2eEnv() },
  ],
});
