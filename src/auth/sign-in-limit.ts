import { createHash, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { rateLimit } from "../db/auth-schema";
import { systemDb } from "../db/client";

const MAX = 10, WINDOW_MS = 15 * 60_000;
const keyOf = (email: string) => `sign-in:${createHash("sha256").update(email.trim().toLowerCase()).digest("hex")}`;

/** Counts one attempt for this address, whoever makes it. False when there were too many. Better Auth itself only limits each IP address. */
export async function allowSignIn(email: string, now = Date.now()): Promise<boolean> {
  const { count, lastRequest } = rateLimit;
  // lastRequest holds the end of the window here, so Better Auth's own cleanup removes the row only after that.
  const [row] = await systemDb.insert(rateLimit).values({ id: randomUUID(), key: keyOf(email), count: 1, lastRequest: now + WINDOW_MS })
    .onConflictDoUpdate({ target: rateLimit.key, set: {
      count: sql`case when ${lastRequest} < ${now} then 1 else ${count} + 1 end`,
      lastRequest: sql`case when ${lastRequest} < ${now} then ${now + WINDOW_MS} else ${lastRequest} end`,
    } }).returning({ count });
  return row.count <= MAX;
}

export async function clearSignIns(email: string): Promise<void> {
  await systemDb.delete(rateLimit).where(eq(rateLimit.key, keyOf(email)));
}
