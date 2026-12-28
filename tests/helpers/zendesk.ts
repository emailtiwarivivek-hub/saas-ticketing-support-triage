import { saveConnection } from "../../src/connectors/connections";
import { reconcile } from "../../src/worker/reconcile";
import { syncTicket } from "../../src/worker/sync-ticket";
import { writeBack } from "../../src/worker/write-back";
import { systemPool } from "../../src/db/client";
import { queuedJobs } from "./db";
import { FakeZendesk } from "./fake-zendesk";

/** Replaces fetch with an in-memory Zendesk. `before` can answer first, or throw as a broken network does. */
export function fakeZendesk() {
  const zendesk = new FakeZendesk();
  const control: { before?: (method: string, path: string) => Response | undefined; after?: (method: string, path: string) => void } = {};
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const url = new URL(address), method = init.method ?? "GET", path = url.pathname + url.search;
    if (url.hostname !== "acme.zendesk.com") throw new Error(`Unexpected request to ${url.hostname}`);
    const early = control.before?.(method, path);
    if (early) return early;
    const answer = zendesk.answer(method, path, init.body ? JSON.parse(String(init.body)) : null, new Headers(init.headers));
    control.after?.(method, path);
    return answer;
  });
  return Object.assign(zendesk, { control });
}

export const connectZendesk = (o: { orgId?: string; needsRefreshAt?: number; startedAt?: Date; askWhenSolved?: boolean } = {}) => saveConnection(o.orgId ?? "org_a", "user_1", {
  provider: "zendesk", externalOrgId: "acme",
  credentials: { accessToken: "SECRET-access", refreshToken: "SECRET-refresh", needsRefreshAt: o.needsRefreshAt ?? Date.now() + 3_600_000, webhookSecret: "zendesk-signing-secret" },
  settings: { workspace: "acme.zendesk.com", teams: [], teamId: null, webhookId: "wh-1", startedAt: (o.startedAt ?? new Date(Date.now() - 60_000)).toISOString(), askWhenSolved: o.askWhenSolved },
});

/** Runs the waiting jobs that talk to Zendesk, as the worker would, until none are left. */
export async function runZendeskJobs(): Promise<void> {
  const take = async <T>(name: "sync-ticket" | "sync-history" | "write-back" | "reconcile", run: (data: T) => Promise<void>) => {
    const jobs = await queuedJobs(name);
    await systemPool.query("delete from pgboss.job where name = $1", [name]);
    for (const { data } of jobs) await run(data as T);
    return jobs.length;
  };
  for (let i = 0; i < 20; i++)
    if (!(await take("reconcile", reconcile) + await take("write-back", writeBack) + await take("sync-ticket", (j: { orgId: string; externalId: string }) => syncTicket(j)) + await take("sync-history", (j: { orgId: string; externalId: string }) => syncTicket(j, true)))) return;
  throw new Error("Zendesk jobs never came to rest");
}
