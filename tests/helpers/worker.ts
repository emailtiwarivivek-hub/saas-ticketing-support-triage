import { testEnv } from "./env";

// Each worker has its own database, so test files can run at the same time.
Object.assign(process.env, testEnv(`support_test_${process.env.VITEST_POOL_ID}`));
