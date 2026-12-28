import { e2eEnv } from "./env";

/** Creates the tables in the browser-test database and empties them. */
async function main() {
  Object.assign(process.env, e2eEnv());
  const { migrateDatabase } = await import("../src/db/migrate");
  await migrateDatabase(process.env.OWNER_DATABASE_URL!, process.env.SYSTEM_DATABASE_URL!);
  const { resetDb } = await import("../tests/helpers/db");
  await resetDb();
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
