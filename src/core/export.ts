import { asc, getTableColumns, gt, is, sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { listMembers } from "../auth/orgs";
import * as schema from "../db/schema";
import { withTenant } from "../db/tenant";

const TABLES = Object.values(schema).flatMap((t) => (is(t, PgTable) && getTableConfig(t).schema === "app" ? [t as PgTable] : []));
const PAGE = 200;

/** Every row of one organisation, one JSON object per line. Read in pages, so size does not matter. Access keys are left out. */
export async function* exportOrg(orgId: string): AsyncGenerator<string> {
  for (const m of await listMembers(orgId)) yield line("members", m);
  for (const table of TABLES) {
    const { name } = getTableConfig(table), { id, orgId: owner } = getTableColumns(table), key = id ?? owner;
    // Attachments can be large, so they are read one at a time.
    const size = name === "attachments" || name === "knowledge_docs" ? 1 : PAGE;
    for (let after: string | undefined, more = true; more;) {
      const rows = await withTenant(orgId, (tx) => tx.select({
        key: sql<string>`${key}::text`, row: sql<object>`to_jsonb(${sql.identifier(name)}) - 'credentials_encrypted' - 'search'`,
      }).from(table).where(sql`${owner} = ${orgId} ${after === undefined ? sql`` : sql`and ${gt(key, after)}`}`).orderBy(asc(key)).limit(size));
      for (const { row } of rows) yield line(name, row);
      after = rows.at(-1)?.key;
      more = rows.length === size;
    }
  }
}

const line = (table: string, row: object) => `${JSON.stringify({ table, row })}\n`;
