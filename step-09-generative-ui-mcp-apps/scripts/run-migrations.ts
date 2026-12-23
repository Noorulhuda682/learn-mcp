// Runs every pending Postgres migration from postgres/migrations/ against the
// shared tenant database and each dedicated tenant database. Files are applied
// in sorted filename order; this includes 0005_semantic_search.sql (pgvector
// extension, policy tables, product embedding columns and forced RLS) and
// 0006_semantic_search_hnsw.sql (the HNSW cosine index on policy passages) for
// both the shared database and every enterprise/tenant database.
//
//   npm run migrate
//
// Environment:
//   DATABASE_URL          owner connection string for the shared database
//   TENANT_DATABASE_URLS  comma-separated owner connection strings for dedicated
//                         tenant databases (one per enterprise tenant). Duplicates
//                         are removed so a URL is migrated once per run.
//
// The D1 auth migrations in migrations/ are applied separately with Wrangler:
//   npx wrangler d1 migrations apply learn-mcp-step-09-auth --local   (or --remote)
//
// Each database records applied files in public.schema_migrations, so re-running
// is safe. Run with Node 26 (which strips TypeScript types natively).

import { Pool } from "pg";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const STEP_DIR = path.resolve(SCRIPT_DIR, "..");
const MIGRATIONS_DIR = path.join(STEP_DIR, "postgres", "migrations");

type Target = { label: string; connectionString: string };

function parseTargets(): Target[] {
  const targets: Target[] = [];
  const shared = process.env.DATABASE_URL?.trim();
  if (shared) targets.push({ label: "shared", connectionString: shared });

  const dedicated = (process.env.TENANT_DATABASE_URLS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  dedicated.forEach((connectionString, index) => {
    targets.push({ label: `tenant-${index + 1}`, connectionString });
  });

  const seen = new Set<string>();
  return targets.filter((target) => {
    if (seen.has(target.connectionString)) return false;
    seen.add(target.connectionString);
    return true;
  });
}

function migrationFiles(): string[] {
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith(".sql"))
    .sort();
}

async function migrateDatabase(target: Target, files: string[]): Promise<void> {
  const pool = new Pool({
    connectionString: target.connectionString,
    connectionTimeoutMillis: 10000,
  });
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        version VARCHAR(255) PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    const appliedResult = await pool.query<{ version: string }>(
      "SELECT version FROM public.schema_migrations ORDER BY version",
    );
    const applied = new Set(appliedResult.rows.map((row) => row.version));
    console.log(`[${target.label}] ${applied.size} migration(s) already applied.`);

    for (const file of files) {
      const version = file.replace(/\.sql$/, "");
      if (applied.has(version)) {
        console.log(`[${target.label}] skip ${version}`);
        continue;
      }

      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query(
          "INSERT INTO public.schema_migrations (version) VALUES ($1)",
          [version],
        );
        await client.query("COMMIT");
        console.log(`[${target.label}] applied ${version}`);
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    }
  } finally {
    await pool.end().catch(() => undefined);
  }
}

async function main(): Promise<void> {
  const targets = parseTargets();
  if (targets.length === 0) {
    console.error("Set DATABASE_URL (shared) and optionally TENANT_DATABASE_URLS (dedicated).");
    process.exit(1);
  }
  const files = migrationFiles();
  if (files.length === 0) {
    console.log("No Postgres migration files found in postgres/migrations/.");
    return;
  }
  for (const target of targets) {
    await migrateDatabase(target, files);
  }
  console.log(`Migrations complete for ${targets.length} database(s).`);
}

main().catch((err: unknown) => {
  console.error("Migration failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
