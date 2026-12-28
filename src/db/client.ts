import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { env } from "../env";

// Next.js reloads modules in development; keep one set of pools.
const cache = globalThis as unknown as { pools?: { app: Pool; system: Pool } };

function connect(connectionString: string) {
  const pool = new Pool({ connectionString, max: 10 });
  // An idle connection dropping must not crash the process; the next query opens a new one.
  pool.on("error", (e) => console.error("database connection lost:", e.message));
  return pool;
}

cache.pools ??= { app: connect(env.APP_DATABASE_URL), system: connect(env.SYSTEM_DATABASE_URL) };

/** Ticket data, under row-level security. Use through `withTenant`. */
export const appPool = cache.pools.app;
/** Login data and the job runner. Cannot read ticket data. */
export const systemPool = cache.pools.system;

export const appDb = drizzle(appPool);
export const systemDb = drizzle(systemPool);
