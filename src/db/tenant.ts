import { sql } from "drizzle-orm";
import { appDb } from "./client";

export type Tx = Parameters<Parameters<typeof appDb.transaction>[0]>[0];

/** The only way to reach ticket data: runs `fn` in a transaction limited to one organisation. */
export async function withTenant<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (!orgId) throw new Error("withTenant needs an organisation");
  return appDb.transaction(async (tx) => {
    // `true` limits the setting to this transaction, so it cannot leak through the pool.
    await tx.execute(sql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}
