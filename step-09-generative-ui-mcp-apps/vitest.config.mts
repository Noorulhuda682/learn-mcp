import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";

// Tests run locally, where Hyperdrive has no remote Neon connection. Point it at a
// local Postgres test database that has every postgres/migrations/*.sql applied,
// including 0005_semantic_search.sql (pgvector extension and policy tables).
// Override it with CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE or
// TEST_DATABASE_URL in your shell.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ??=
  process.env.TEST_DATABASE_URL ??
  "postgresql://connector_no_bypassrls:test_password@127.0.0.1:5432/learn_mcp_step_09_test";
// Local tests reuse the same Postgres database for both bindings because a local
// Hyperdrive has no remote Neon connection. The tenant router still selects the
// dedicated binding for enterprise companies, and in production this points at
// that company's own Neon database.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE ??=
  process.env.TEST_ENTERPRISE_DATABASE_URL ??
  process.env.TEST_DATABASE_URL ??
  "postgresql://connector_no_bypassrls:test_password@127.0.0.1:5432/learn_mcp_step_09_test";

// The migration files for the auth database, read in Node so the tests can apply
// them to a fresh D1 database before each test file runs (see test/setup.ts).
const migrations = await readD1Migrations("migrations");

// Runs the tests inside the Workers runtime, so the code under test sees the same
// globals (Request, Response, Intl) and bindings as in production.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // Unit tests and CI run locally and need no Cloudflare login or network:
      // remote bindings (Workers AI, Hyperdrive) stay off and the deterministic
      // test embedder is selected instead of @cf/baai/bge-m3.
      remoteBindings: false,
      miniflare: {
        bindings: {
          // The tests call the Worker at https://example.com, so its public origin is set to match.
          BETTER_AUTH_URL: "https://example.com",
          // A test-only secret. The real one lives in .dev.vars and in `wrangler secret`.
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
          // The fake identity provider the SSO tests register. Real deployments list
          // only the IdP origins they have vetted.
          SSO_TRUSTED_IDP_ORIGINS: "https://idp.acme.com",
          // Passages and queries both use the deterministic 1,024-dimension test
          // embedder, so tests need no Workers AI call and stay comparable.
          EMBEDDING_PROVIDER: "test",
          // Measured with the test embedder: relevant questions score about
          // 0.35-0.67 and unrelated ones below 0.20. Production uses the
          // default 0.6, measured with the real bge-m3 model.
          SEARCH_SIMILARITY_THRESHOLD: "0.3",
          TEST_MIGRATIONS: migrations,
        },
      },
    }),
  ],
  test: {
    setupFiles: ["./test/setup.ts"],
  },
});
