import { saveConnection } from "../../src/connectors/connections";
import { CLOUD_ID, FakeJira, JIRA_SITE } from "./fake-jira";

/** Replaces fetch with an in-memory Jira. `before` can answer first. */
export function fakeJira() {
  const control: { before?: (method: string, path: string, token: string | null) => Response | undefined } = {};
  const jira = Object.assign(new FakeJira(), { control, asked: [] as { method: string; path: string; body: Record<string, unknown> | null }[] });
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const url = new URL(address), method = init.method ?? "GET", path = url.pathname + url.search;
    if (!["api.atlassian.com", "auth.atlassian.com"].includes(url.hostname)) throw new Error(`Unexpected request to ${url.hostname}`);
    const body = init.body ? JSON.parse(String(init.body)) : null;
    jira.asked.push({ method, path, body });
    return control.before?.(method, path, new Headers(init.headers).get("authorization")) ?? jira.answer(method, path, body);
  });
  return jira;
}

export const connectJira = (o: { needsRefreshAt?: number; teamId?: string | null; webhookId?: string; webhookExpiresAt?: string } = {}) => saveConnection("org_a", "user_1", {
  provider: "jira", externalOrgId: JIRA_SITE,
  credentials: { accessToken: "SECRET-access", refreshToken: "SECRET-refresh", needsRefreshAt: o.needsRefreshAt ?? Date.now() + 3_600_000 },
  settings: { workspace: JIRA_SITE, cloudId: CLOUD_ID, teams: [{ id: "10000", name: "IT work (IT)" }], teamId: o.teamId === undefined ? "10000" : o.teamId, webhookId: o.webhookId, webhookExpiresAt: o.webhookExpiresAt },
});
