import { sql } from "drizzle-orm";
import { fromDrizzle, PgBoss, type QueueOptions } from "pg-boss";
import { systemPool } from "../db/client";
import type { Tx } from "../db/tenant";

export type Jobs = {
  "process-inbound": { orgId: string; inboundId: string };
  "send-reply": { orgId: string; messageId: string };
  "import-doc": { orgId: string; docId: string };
  "run-agent": { orgId: string; ticketId: string; messageId: string };
  "run-action": { orgId: string; proposalId: string };
  "issue-count": { orgId: string; issueId: string };
  "issue-changed": { orgId: string; eventId: string };
  "apply-retention": Record<string, never>;
  "check-issues": Record<string, never>;
  "check-thanks": { orgId: string; ticketId: string; messageId: string };
  "settle-resolution": { orgId: string; ticketId: string; resolutionId: string };
  "connection-alert": { orgId: string; connectionId: string };
  "auto-send": { orgId: string; draftId: string };
  "autonomy-alert": { orgId: string; ticketType: string; reason: string };
  "budget-alert": { orgId: string; percent: 80 | 100 };
  "sla-check": { orgId: string; ticketId: string; kind: "first_response" | "resolution" };
};

export const QUEUES: Record<keyof Jobs, QueueOptions> = {
  "process-inbound": { retryLimit: 8, retryDelay: 5, retryBackoff: true },
  "send-reply": { retryLimit: 5, retryDelay: 30, retryBackoff: true, expireInSeconds: 120 },
  "import-doc": { retryLimit: 2, retryDelay: 30, retryBackoff: true, expireInSeconds: 180 },
  // Five retries over about an hour, for when the model service is down.
  "run-agent": { retryLimit: 5, retryDelay: 120, retryBackoff: true, expireInSeconds: 1800 },
  "run-action": { retryLimit: 5, retryDelay: 15, retryBackoff: true, expireInSeconds: 120 },
  "issue-count": { retryLimit: 5, retryDelay: 60, retryBackoff: true },
  "issue-changed": { retryLimit: 8, retryDelay: 15, retryBackoff: true, expireInSeconds: 60 },
  "apply-retention": { retryLimit: 2, retryDelay: 600, expireInSeconds: 3600 },
  "check-issues": { retryLimit: 2, retryDelay: 600 },
  "check-thanks": { retryLimit: 5, retryDelay: 15, retryBackoff: true, expireInSeconds: 600 },
  "settle-resolution": { retryLimit: 5, retryDelay: 30, retryBackoff: true },
  "connection-alert": { retryLimit: 5, retryDelay: 30, retryBackoff: true },
  "auto-send": { retryLimit: 3, retryDelay: 15, retryBackoff: true },
  "autonomy-alert": { retryLimit: 5, retryDelay: 30, retryBackoff: true },
  "budget-alert": { retryLimit: 5, retryDelay: 30, retryBackoff: true },
  "sla-check": { retryLimit: 5, retryDelay: 30, retryBackoff: true },
};

const executeSql = (text: string, values?: unknown[]) => systemPool.query(text, values);
const cache = globalThis as unknown as { jobSender?: Promise<PgBoss> };

// Only sends. It reads queue settings through systemPool, so it never waits for an
// app connection while the caller's transaction is holding one.
function sender(): Promise<PgBoss> {
  cache.jobSender ??= (async () => {
    const boss = new PgBoss({
      db: { executeSql }, migrate: false, createSchema: false, supervise: false, schedule: false, registerInstance: false,
    });
    boss.on("error", (e) => console.error("job queue:", e.message));
    return boss.start();
  })().catch((e) => { cache.jobSender = undefined; throw e; });
  return cache.jobSender;
}

/** Queues a job that exists only if `tx` commits. */
export async function enqueue<K extends keyof Jobs>(
  tx: Tx, name: K, data: Jobs[K], opts: { startAfter?: Date } = {},
): Promise<void> {
  const id = await (await sender()).send(name, data, { ...opts, db: fromDrizzle(tx, sql) });
  if (!id) throw new Error(`Could not queue ${name}`);
}
