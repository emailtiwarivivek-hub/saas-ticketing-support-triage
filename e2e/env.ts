import { testEnv } from "../tests/helpers/env";

export const APP_URL = "http://localhost:3101";
export const FAKE_GEMINI_PORT = 3102;
export const FAKE_LINEAR_PORT = 3103;
export const FAKE_LINEAR_URL = `http://127.0.0.1:${FAKE_LINEAR_PORT}`;
export const FAKE_SERVICES_PORT = 3106;
export const FAKE_SERVICES_URL = `http://127.0.0.1:${FAKE_SERVICES_PORT}`;
export const e2eEnv = (): Record<string, string> => ({
  ...testEnv("support_e2e"), APP_URL, GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${FAKE_GEMINI_PORT}`, LINEAR_API_URL: FAKE_LINEAR_URL,
  ZENDESK_API_URL: `${FAKE_SERVICES_URL}/zendesk/{subdomain}`, SHOPIFY_API_URL: `${FAKE_SERVICES_URL}/shopify/{shop}` });
