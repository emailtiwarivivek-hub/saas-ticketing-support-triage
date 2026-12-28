import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { PgBoss } from "pg-boss";
import { QUEUES } from "../worker/queues";
import { createUsers } from "./create-users";
import { withDatabaseUrls } from "./urls";

export async function migrateDatabase(ownerUrl: string, systemUrl: string) {
  const owner = new Pool({ connectionString: ownerUrl, max: 1 });
  try {
    await migrate(drizzle(owner), { migrationsFolder: "drizzle" });
  } finally {
    await owner.end();
  }

  // The job tables belong to support_system, so it installs them and lets support_app add jobs.
  const boss = new PgBoss({ connectionString: systemUrl, createSchema: false, supervise: false, schedule: false });
  boss.on("error", (e) => console.error("job queue:", e.message));
  const system = new Pool({ connectionString: systemUrl, max: 1 });
  try {
    await boss.start();
    for (const [name, options] of Object.entries(QUEUES)) {
      await boss.createQueue(name, options);
      await boss.updateQueue(name, options);
    }
    await system.query(`
      grant usage on schema pgboss to support_app;
      grant select on pgboss.queue to support_app;
      grant insert, select (id) on pgboss.job, pgboss.job_common to support_app`);
  } finally {
    await boss.stop({ graceful: false });
    await system.end();
  }
}

if (process.argv[1]?.endsWith("migrate.ts")) {
  const { ADMIN_DATABASE_URL, OWNER_DATABASE_URL, APP_DATABASE_URL, SYSTEM_DATABASE_URL } = withDatabaseUrls(process.env);
  if (!OWNER_DATABASE_URL || !SYSTEM_DATABASE_URL)
    throw new Error("OWNER_DATABASE_URL and SYSTEM_DATABASE_URL are required");
  if (ADMIN_DATABASE_URL && !APP_DATABASE_URL) throw new Error("ADMIN_DATABASE_URL also needs APP_DATABASE_URL");
  // Only on a host: here docker/init.sql made the users.
  const users = ADMIN_DATABASE_URL ? createUsers(ADMIN_DATABASE_URL, [OWNER_DATABASE_URL, APP_DATABASE_URL!, SYSTEM_DATABASE_URL]) : Promise.resolve();
  users.then(() => migrateDatabase(OWNER_DATABASE_URL, SYSTEM_DATABASE_URL)).then(
    () => { console.log("Database is up to date."); process.exit(0); },
    (e) => { console.error(e); process.exit(1); },
  );
}
