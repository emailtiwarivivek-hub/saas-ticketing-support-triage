import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

/** The settings from .env.example, pointed at another database. Tests never read .env. */
export function testEnv(database: string): Record<string, string> {
  const env = parseEnv(readFileSync(".env.example", "utf8")) as Record<string, string>;
  for (const key of ["OWNER_DATABASE_URL", "APP_DATABASE_URL", "SYSTEM_DATABASE_URL"])
    env[key] = env[key].replace(/\/support$/, `/${database}`);
  // Never the real services: nothing listens here, so calls fail at once.
  return { ...env, POSTMARK_API_URL: "http://127.0.0.1:59999", GEMINI_API_KEY: "test", GOOGLE_GEMINI_BASE_URL: "http://127.0.0.1:9",
    LINEAR_CLIENT_ID: "client", LINEAR_CLIENT_SECRET: "secret", LINEAR_WEBHOOK_SECRET: "webhook-secret",
    JIRA_CLIENT_ID: "client", JIRA_CLIENT_SECRET: "jira-secret",
    SHOPIFY_CLIENT_ID: "shop-client", SHOPIFY_CLIENT_SECRET: "shop-secret",
    ZENDESK_CLIENT_ID: "zd-client", ZENDESK_CLIENT_SECRET: "zd-secret" };
}
