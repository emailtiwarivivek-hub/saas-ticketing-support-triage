import { WORKERS } from "../../vitest.config.mjs";
import { testEnv } from "./env";

export default async function setup() {
  Object.assign(process.env, testEnv("support_test_1"));
  const { migrateDatabase } = await import("../../src/db/migrate");
  await Promise.all(Array.from({ length: WORKERS }, (_, i) => {
    const env = testEnv(`support_test_${i + 1}`);
    return migrateDatabase(env.OWNER_DATABASE_URL, env.SYSTEM_DATABASE_URL);
  }));
}
