import { appPool, systemPool } from "../../../db/client";

export const dynamic = "force-dynamic";

/** For the host: whether this copy of the app can serve requests. Problems elsewhere must not make the host restart it. */
export async function GET(): Promise<Response> {
  try {
    await Promise.all([appPool.query("select 1"), systemPool.query("select 1")]);
    return new Response("OK");
  } catch {
    return new Response("Database unreachable", { status: 503 });
  }
}
