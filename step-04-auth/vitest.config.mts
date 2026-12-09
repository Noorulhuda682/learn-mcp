import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";

// The migration files for the auth database, read in Node so the tests can apply
// them to a fresh D1 database before each test file runs (see test/setup.ts).
const migrations = await readD1Migrations("migrations");

// Runs the tests inside the Workers runtime, so the code under test sees the same
// globals (Request, Response, Intl) and bindings as in production.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          // The tests call the Worker at https://example.com, so its public origin is set to match.
          BETTER_AUTH_URL: "https://example.com",
          // A test-only secret. The real one lives in .dev.vars and in `wrangler secret`.
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
          TEST_MIGRATIONS: migrations,
        },
      },
    }),
  ],
  test: {
    setupFiles: ["./test/setup.ts"],
  },
});
