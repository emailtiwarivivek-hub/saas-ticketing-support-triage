import { z } from "zod";
import { withDatabaseUrls } from "./db/urls";

const isExample = (s: string) => s.startsWith("development-only") || /:dev_\w+@/.test(s);

/** Exported for tests. */
export const schema = z
  .object({
    APP_DATABASE_URL: z.url(),
    SYSTEM_DATABASE_URL: z.url(),
    APP_URL: z.url(),
    BETTER_AUTH_SECRET: z.string().min(32),
    // Where the host's proxy puts the visitor's address. Limits per visitor rely on it, so visitors must not be able to set it.
    CLIENT_IP_HEADER: z.string().min(1).default("x-forwarded-for"),
    INBOUND_DOMAIN: z.string().min(1).toLowerCase(),
    SYSTEM_EMAIL_FROM: z.string().min(3),
    EMAIL_MODE: z.enum(["file", "postmark"]),
    POSTMARK_SERVER_TOKEN: z.string().optional(),
    // Changed only by the failure drill, which uses a stand-in for Postmark.
    POSTMARK_API_URL: z.url().default("https://api.postmarkapp.com"),
    MODEL: z.string().min(1).default("gemini-helium"),
    // For all organisations together, because whoever runs this service pays for all of them.
    AI_MONTHLY_LIMIT_USD: z.coerce.number().positive().default(100),
    // Without it, tickets work and show "AI unavailable".
    GEMINI_API_KEY: z.string().optional(),
    // Base64 keys of 32 bytes for stored credentials, separated by commas. The last one encrypts; the others still decrypt.
    CREDENTIALS_KEYS: z.string().optional().transform((s) => (s ? s.split(",").map((k) => Buffer.from(k, "base64")) : []))
      .refine((keys) => keys.every((k) => k.length === 32), "each key must be 32 bytes in base64"),
    // Changed only by the browser tests, which use a stand-in for Linear.
    LINEAR_API_URL: z.url().default("https://api.linear.app"),
    LINEAR_CLIENT_ID: z.string().optional(),
    LINEAR_CLIENT_SECRET: z.string().optional(),
    LINEAR_WEBHOOK_SECRET: z.string().optional(),
    // Changed only by tests, which use a stand-in for Jira.
    JIRA_AUTH_URL: z.url().default("https://auth.atlassian.com"),
    JIRA_API_URL: z.url().default("https://api.atlassian.com"),
    JIRA_CLIENT_ID: z.string().optional(),
    JIRA_CLIENT_SECRET: z.string().optional(),
    // Changed only by tests, which use a stand-in for Zendesk.
    ZENDESK_API_URL: z.string().default("https://{subdomain}.zendesk.com"),
    ZENDESK_CLIENT_ID: z.string().optional(),
    ZENDESK_CLIENT_SECRET: z.string().optional(),
    // From Zendesk's marketplace portal, once the app is registered there.
    ZENDESK_MARKETPLACE_NAME: z.string().optional(),
    ZENDESK_MARKETPLACE_ORG_ID: z.string().optional(),
    ZENDESK_MARKETPLACE_APP_ID: z.string().optional(),
    // Changed only by tests, which use a stand-in for Shopify.
    SHOPIFY_API_URL: z.string().default("https://{shop}"),
    SHOPIFY_CLIENT_ID: z.string().optional(),
    SHOPIFY_CLIENT_SECRET: z.string().optional(),
    POSTMARK_WEBHOOK_USER: z.string().min(1),
    POSTMARK_WEBHOOK_PASSWORD: z.string().min(16),
  })
  .refine((e) => e.EMAIL_MODE === "file" || e.POSTMARK_SERVER_TOKEN, {
    message: "POSTMARK_SERVER_TOKEN is required when EMAIL_MODE=postmark",
  })
  .refine((e) => !e.LINEAR_CLIENT_ID || (e.LINEAR_CLIENT_SECRET && e.LINEAR_WEBHOOK_SECRET && e.CREDENTIALS_KEYS.length), {
    message: "LINEAR_CLIENT_ID also needs LINEAR_CLIENT_SECRET, LINEAR_WEBHOOK_SECRET and CREDENTIALS_KEYS",
  })
  .refine((e) => !e.JIRA_CLIENT_ID || (e.JIRA_CLIENT_SECRET && e.CREDENTIALS_KEYS.length), {
    message: "JIRA_CLIENT_ID also needs JIRA_CLIENT_SECRET and CREDENTIALS_KEYS",
  })
  .refine((e) => !e.ZENDESK_CLIENT_ID || (e.ZENDESK_CLIENT_SECRET && e.CREDENTIALS_KEYS.length), {
    message: "ZENDESK_CLIENT_ID also needs ZENDESK_CLIENT_SECRET and CREDENTIALS_KEYS",
  })
  .refine((e) => !e.SHOPIFY_CLIENT_ID || (e.SHOPIFY_CLIENT_SECRET && e.CREDENTIALS_KEYS.length), {
    message: "SHOPIFY_CLIENT_ID also needs SHOPIFY_CLIENT_SECRET and CREDENTIALS_KEYS",
  })
  // The values in .env.example are public, so anyone could sign in or read stored credentials with them.
  .refine((e) => ["localhost", "127.0.0.1"].includes(new URL(e.APP_URL).hostname)
    || ![e.BETTER_AUTH_SECRET, e.POSTMARK_WEBHOOK_PASSWORD, e.APP_DATABASE_URL, e.SYSTEM_DATABASE_URL, ...e.CREDENTIALS_KEYS.map(String)].some(isExample), {
    message: "Secrets from .env.example work only on localhost. Make new ones.",
  });

export const env = schema.parse(withDatabaseUrls(process.env));
