/// <reference types="@cloudflare/vitest-plugin/types" />
import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "@cloudflare/vitest-plugin";

// Each test file gets a fresh auth database with the schema from migrations/.
// TEST_MIGRATIONS is the list vitest.config.mts reads from migrations/ in Node.
const { AUTH_DB, TEST_MIGRATIONS } = env as unknown as { AUTH_DB: D1Database; TEST_MIGRATIONS: D1Migration[] };
await applyD1Migrations(AUTH_DB, TEST_MIGRATIONS);
