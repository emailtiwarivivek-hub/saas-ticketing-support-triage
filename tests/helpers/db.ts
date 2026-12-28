import { Pool } from "pg";
import { systemPool } from "../../src/db/client";
import type { Jobs } from "../../src/worker/queue";

const url = process.env.OWNER_DATABASE_URL!;
const owner = new Pool({ connectionString: url, max: 1, allowExitOnIdle: true });

/** Empties every table in the test database. */
export async function resetDb(): Promise<void> {
  if (![url, process.env.SYSTEM_DATABASE_URL!].every((u) => /\/support_(test_\d|e2e)$/.test(u)))
    throw new Error("resetDb only runs on test databases");
  // Only tables with something in them: emptying all of them for every test makes Postgres write thousands of files.
  // Sizes, because row-level security hides the rows from the owner.
  const { rows } = await owner.query<{ list: string | null }>(
    `select string_agg(format('%I.%I', schemaname, tablename), ', ') as list
     from pg_tables where schemaname in ('app', 'auth', 'control') and pg_relation_size(format('%I.%I', schemaname, tablename)::regclass) > 0`);
  if (rows[0].list) await owner.query(`truncate ${rows[0].list} cascade`);
  await systemPool.query("delete from pgboss.job");
}

export async function queuedJobs<K extends keyof Jobs>(name: K): Promise<{ data: Jobs[K]; startAfter: Date }[]> {
  const { rows } = await systemPool.query(
    `select data, start_after as "startAfter" from pgboss.job where name = $1 order by start_after, created_on`, [name]);
  return rows;
}
