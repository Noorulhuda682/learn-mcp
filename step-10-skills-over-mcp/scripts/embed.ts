// Embeds and loads the step 08 sample sales policies and product descriptions
// into the tenant database.
//
//   npm run embed                 real run with @cf/baai/bge-m3 via Workers AI REST
//   npm run embed -- --dry-run    preview the documents and passages; no network, no writes
//   EMBEDDING_PROVIDER=test DATABASE_URL=... npm run embed
//                                 local deterministic seed with the test embedder
//
// Real runs read WORKERS_AI_API_TOKEN (and WORKERS_AI_ACCOUNT_ID) from the
// git-ignored file .env.workers-ai in this step folder, or from the shell.
// They deliberately do NOT read CLOUDFLARE_API_TOKEN: Wrangler uses that token
// for deploys, so a Workers AI token should stay separate and scoped.
//
// Optional in .env.workers-ai or the shell:
//   EMBED_ORG_IDS=<org-id-for-Acme>,<org-id-for-Globex>
//     The two company org IDs to seed. Defaults to the sample IDs acme-corp
//     and globex-corp. Use your Better Auth company IDs for the real demo.
//   EMBEDDING_PROVIDER=test
//     Use the deterministic test embedder instead of Workers AI.
//
// The database connection comes from DATABASE_URL (or TEST_DATABASE_URL locally).
// Every write happens inside forTenant(), so app.tenant_id is set per transaction
// and forced RLS accepts only that company's rows.

import { Pool } from "pg";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
  assertSameEmbeddingModel,
  createTestEmbedder,
  type Embedder,
} from "../src/embeddings/embed.ts";
import { POLICY_COMPANIES, splitNumberedRules, type SeedCompany } from "../src/embeddings/policies.ts";
import { seedCompanyContent } from "../src/embeddings/seed.ts";
import { forTenant } from "../src/tenant/tenant.ts";
import type { TenantDatabase } from "../src/tenant/router.ts";
import {
  PROVIDER_MODELS,
  createWorkersAiRestEmbedder,
  errorMessage,
  isTruthy,
  loadMergedEnv,
  providerFromEnv,
  requireDatabaseUrl,
  requireWorkersAiCredentials,
  type Provider,
  type ScriptEnv,
} from "./lib/embedding-script.ts";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const STEP_DIR = path.resolve(SCRIPT_DIR, "..");
const ENV_FILE = path.join(STEP_DIR, ".env.workers-ai");

type CompanyTarget = {
  company: SeedCompany;
  orgId: string;
};

function parseArgs(argv: string[]): { dryRun: boolean; help: boolean } {
  let dryRun = false;
  let help = false;
  for (const arg of argv) {
    if (arg === "--dry-run") dryRun = true;
    else if (arg === "--help" || arg === "-h") help = true;
    else throw new Error(`Unknown argument "${arg}". Run with --help for usage.`);
  }
  return { dryRun, help };
}

function printHelp(): void {
  console.log(`Usage:
  npm run embed
  npm run embed -- --dry-run
  npm run embed -- --help

Environment / ${ENV_FILE} (git-ignored; shell variables win):
  WORKERS_AI_API_TOKEN=...       scoped Workers AI token (never CLOUDFLARE_API_TOKEN)
  WORKERS_AI_ACCOUNT_ID=...      Cloudflare account ID for the REST endpoint
  EMBED_ORG_IDS=<a>,<b>          optional org IDs for the two companies
                                 (default: ${POLICY_COMPANIES.map((c) => c.defaultOrgId).join(",")})
  EMBEDDING_PROVIDER=workers-ai  default; use "test" for the deterministic offline embedder
  DATABASE_URL=postgres://...    shared tenant database connection (or TEST_DATABASE_URL)

Examples:
  npm run embed -- --dry-run
  EMBEDDING_PROVIDER=test DATABASE_URL=postgres://... npm run embed
  EMBED_ORG_IDS=<org-a>,<org-b> npm run embed

A real run embeds with ${EMBEDDING_MODEL} (${EMBEDDING_DIMENSIONS} dimensions).
No token is needed for --dry-run or EMBEDDING_PROVIDER=test.`);
}

function companyTargets(env: ScriptEnv): CompanyTarget[] {
  const raw = (env.EMBED_ORG_IDS ?? "").trim();
  const orgIds = raw
    ? raw.split(",").map((value) => value.trim()).filter(Boolean)
    : POLICY_COMPANIES.map((company) => company.defaultOrgId);
  if (orgIds.length !== POLICY_COMPANIES.length) {
    throw new Error(
      `EMBED_ORG_IDS must list exactly ${POLICY_COMPANIES.length} comma-separated org IDs ` +
        "(one for each sample company).",
    );
  }
  if (new Set(orgIds).size !== orgIds.length) {
    throw new Error("EMBED_ORG_IDS must list two different companies.");
  }
  return POLICY_COMPANIES.map((company, index) => ({ company, orgId: orgIds[index]! }));
}

function printDryRun(targets: CompanyTarget[], provider: Provider): void {
  const model = PROVIDER_MODELS[provider];
  console.log(`Dry run: no network calls and no database writes.`);
  console.log(`Embedding model would be "${model}" (${EMBEDDING_DIMENSIONS} dimensions).`);
  for (const { company, orgId } of targets) {
    let passageCount = 0;
    const docSummary = company.documents.map((document) => {
      const rules = splitNumberedRules(document.content);
      passageCount += rules.length;
      return `${document.documentId} (${rules.length})`;
    });
    console.log(
      `- ${company.name} [${orgId}]: ${company.documents.length} documents [${docSummary.join(", ")}], ` +
        `${passageCount} passages, ${Object.keys(company.productDescriptions).length} product descriptions.`,
    );
  }
  console.log("Set WORKERS_AI_API_TOKEN and WORKERS_AI_ACCOUNT_ID to run the real embedder, or use EMBEDDING_PROVIDER=test locally.");
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const env = loadMergedEnv(ENV_FILE);
  const provider = providerFromEnv(env);
  const targets = companyTargets(env);
  const dryRun = args.dryRun || isTruthy(env.EMBED_DRY_RUN);
  if (dryRun) {
    printDryRun(targets, provider);
    return;
  }

  let embedder: Embedder;
  if (provider === "test") {
    embedder = createTestEmbedder();
  } else {
    const { token, accountId } = requireWorkersAiCredentials(
      env,
      ENV_FILE,
      "For a token-free preview run `npm run embed -- --dry-run`.",
    );
    embedder = createWorkersAiRestEmbedder(token, accountId);
  }
  assertSameEmbeddingModel(PROVIDER_MODELS[provider], embedder.model);

  const databaseUrl = requireDatabaseUrl(env, "npm run embed");
  const pool = new Pool({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 10000,
    query_timeout: 30000,
  });
  const db: TenantDatabase = {
    withTenant: (tenant, fn) => forTenant(pool, tenant, fn),
  };

  try {
    console.log(`Embedding with "${embedder.model}" (${embedder.provider})...`);
    for (const { company, orgId } of targets) {
      const result = await seedCompanyContent(
        db,
        { userId: "embed-script", orgId, role: "admin", tier: "shared" },
        company,
        embedder,
      );
      console.log(
        `- ${result.company} [${orgId}]: ${result.documents} documents, ` +
          `${result.passages} passages, ${result.productsUpdated} product description(s) updated.`,
      );
    }
    console.log(`Done. Embeddings use "${embedder.model}" for passages and queries.`);
  } finally {
    await pool.end().catch(() => undefined);
  }
}

main().catch((err: unknown) => {
  console.error(`Embed failed: ${errorMessage(err)}`);
  process.exit(1);
});
