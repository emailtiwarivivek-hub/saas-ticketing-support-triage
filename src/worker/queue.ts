import { sql } from "drizzle-orm";
import { fromDrizzle, PgBoss } from "pg-boss";
import { systemPool } from "../db/client";
import type { Tx } from "../db/tenant";
import type { Jobs } from "./queues";

export { QUEUES, type Jobs } from "./queues";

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
