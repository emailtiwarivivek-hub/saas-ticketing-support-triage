import { defineConfig } from "vitest/config";

/** docker/init.sql creates this many test databases. */
export const WORKERS = 4;

export default defineConfig({
  test: {
    globals: true,
    include: ["tests/**/*.test.ts"],
    globalSetup: "tests/helpers/setup.ts",
    setupFiles: "tests/helpers/worker.ts",
    maxWorkers: WORKERS,
    // Most tests use a real database, which is slow on a busy computer.
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
