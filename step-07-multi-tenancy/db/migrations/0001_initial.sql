-- 0001_initial.sql: Create the schema_migrations table to track applied migrations.
-- This table lives in the Neon Postgres database (public.schema_migrations) and is
-- queried by the run-migrations.ts script to determine which numbered migration
-- files have already been run. Each row represents one migration version that has
-- been applied in order. The table is idempotent: re-running the migration runner
-- will skip versions already present.
--
-- Usage: npx ts-node scripts/run-migrations.ts
--        or: npm run migrate (once a npm script is added)

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version VARCHAR(255) PRIMARY KEY,
  applied_at TIMESTAMP WITH TIME ZONE DEFAULT now()
);