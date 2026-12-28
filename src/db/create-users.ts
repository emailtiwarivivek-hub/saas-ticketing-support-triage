import { escapeIdentifier, escapeLiteral, Pool } from "pg";

/** Does on a host what docker/init.sql does here, as the host's own admin, who is not a superuser. Safe to repeat; it also applies changed passwords. */
export async function createUsers(adminUrl: string, urls: string[]) {
  const admin = new Pool({ connectionString: adminUrl, max: 1 });
  try {
    for (const { username, password } of urls.map((u) => new URL(u))) {
      const { rowCount } = await admin.query("select 1 from pg_roles where rolname = $1", [username]);
      await admin.query(`${rowCount ? "alter" : "create"} role ${escapeIdentifier(username)} login password ${escapeLiteral(decodeURIComponent(password))}`);
    }
    const { rows: [{ db }] } = await admin.query("select current_database() as db");
    await admin.query(`
      grant create on database ${escapeIdentifier(db)} to support_owner;
      grant support_system to current_user with set true;
      create schema if not exists pgboss authorization support_system`);
  } finally {
    await admin.end();
  }
}
