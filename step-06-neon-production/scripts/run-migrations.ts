// run-migrations.ts
// Purpose: Run pending SQL migration files from db/migrations/ against the Neon
// Postgres database. Tracks applied versions in public.schema_migrations.
//
// Prerequisites:
//   - DATABASE_URL must be available (in .dev.vars locally, or Wrangler secrets
//     when deployed). The pool is initialized in src/index.ts using env.DATABASE_URL.
//   - public.schema_migrations table exists (created by 0001_initial.sql).
//
// Run:
//   npx ts-node scripts/run-migrations.ts
//
// Behaviour:
//   - Reads .sql files from db/migrations/ sorted by filename (numeric prefix)
//   - Queries public.schema_migrations for already-applied versions
//   - Executes each pending migration via pool.query() in order
//   - Inserts a row into public.schema_migrations for each applied version
//   - Idempotent: re-running safely skips already-applied migrations

import { Pool } from "pg";
import fs from "fs";
import path from "path";

// Resolve db/migrations/ relative to the step folder (two levels up from scripts/)
const STEP_DIR = path.resolve(__dirname, "..");
const MIGRATIONS_DIR = path.join(STEP_DIR, "db", "migrations");

// pg pool: initialized once in src/index.ts using env.DATABASE_URL.
// We reference the same pool via the global object so the script can reuse it.
const pool = (global as any).neonPgPool;

// ---------------------------------------------------------------------------
// Initialise a minimal pool if one isn't already wired up (for ad-hoc runs).
// ---------------------------------------------------------------------------
if (!pool && process.env.DATABASE_URL) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (global as any).neonPgPool = new Pool({
    connectionString: process.env.DATABASE_URL,
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-on-chain
  (global as any).neonPgPool!.on("error", (err) => {
    console.error("Neon pg pool error (migration script):", err);
  });
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function runMigrations() {
  // Ensure pool is available
  const effectivePool = (global as any).neonPgPool || new Pool({ connectionString: process.env.DATABASE_URL });

  // 1. Read all .sql files from db/migrations/, sorted by filename (numeric prefix)
  const migrationFiles = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  if (migrationFiles.length === 0) {
    console.log("No migration files found in db/migrations/");
    return;
  }

  // 2. Query already-applied versions from public.schema_migrations
  const client = await effectivePool.connect();
  const { rows: appliedRows } = await client.query<
    { version: string }
  >("SELECT version FROM public.schema_migrations ORDER BY version");
  const applied: Set<string> = new Set(appliedRows.map((r) => r.version));
  console.log(` Found ${applied.size} already-applied migration(s).`);

  // 3. Run pending migrations in order
  for (const file of migrationFiles) {
    const version = file.replace(/\.sql$/, ""); // e.g. "0001_initial"

    if (applied.has(version)) {
      console.log(` Skipping "${version}" — already applied.`);
      continue;
    }

    const filePath = path.join(MIGRATIONS_DIR, file);
    const sql = fs.readFileSync(filePath, "utf-8");
    console.log(` Running migration: ${version}`);

    await client.query(sql);

    // 3b. Record the applied version
    await client.query(
      "INSERT INTO public.schema_migrations (version) VALUES ($1)",
      [version]
    );
    console.log(` Applied migration: ${version}`);
  }

  console.log(" Migrations complete.");
  client.release();
}

runMigrations().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});