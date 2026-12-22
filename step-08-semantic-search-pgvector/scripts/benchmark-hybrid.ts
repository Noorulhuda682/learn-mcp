// Benchmarks pure vector search against hybrid (vector + PostgreSQL full-text)
// search for the three SKU/product-code queries in evals/hybrid-sku.json.
//
//   EMBEDDING_PROVIDER=test DATABASE_URL=postgresql://... npm run eval:hybrid
//   npm run eval:hybrid                    real @cf/baai/bge-m3 via Workers AI REST
//
// The products are upserted into the isolated tenant `eval-sku-corp`, so
// running this never changes a real company's catalogue. The connector role has
// no DELETE on products, so those isolated eval rows stay in place and are
// updated in place on the next run.

import { Pool } from "pg";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  assertSameEmbeddingModel,
  createTestEmbedder,
  validateEmbeddingVectors,
  type Embedder,
} from "../src/embeddings/embed.ts";
import {
  embedQuery,
  searchProducts,
  toVectorLiteral,
} from "../src/search/retrieval.ts";
import { forTenant, type Tenant } from "../src/tenant/tenant.ts";
import type { TenantDatabase } from "../src/tenant/router.ts";
import {
  PROVIDER_MODELS,
  createWorkersAiRestEmbedder,
  errorMessage,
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
const BENCHMARK_FILE = path.join(STEP_DIR, "evals", "hybrid-sku.json");
const EVAL_FILE = path.join(STEP_DIR, "evals", "retrieval.json");

type BenchmarkProduct = {
  productId: string;
  productName: string;
  description: string;
};

type BenchmarkQuery = {
  query: string;
  expectedProductId: string;
};

type BenchmarkFile = {
  products: BenchmarkProduct[];
  queries: BenchmarkQuery[];
};

function parseArgs(argv: string[]): { help: boolean } {
  let help = false;
  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") help = true;
    else throw new Error(`Unknown argument "${arg}". Run with --help for usage.`);
  }
  return { help };
}

function printHelp(): void {
  console.log(`Usage:
  npm run eval:hybrid
  npm run eval:hybrid -- --help

Runs the three SKU queries in evals/hybrid-sku.json against the isolated
tenant eval-sku-corp, once with vector-only search and once with the hybrid
word-match path used by find_products. Uses the same active embedder as
eval:retrieval (EMBEDDING_PROVIDER=test offline, or real Workers AI REST).`);
}

function loadBenchmark(): BenchmarkFile {
  const parsed = JSON.parse(fs.readFileSync(BENCHMARK_FILE, "utf8")) as BenchmarkFile;
  if (!Array.isArray(parsed.products) || parsed.products.length !== 3) {
    throw new Error("evals/hybrid-sku.json must contain exactly 3 products.");
  }
  if (!Array.isArray(parsed.queries) || parsed.queries.length !== 3) {
    throw new Error("evals/hybrid-sku.json must contain exactly 3 queries.");
  }
  return parsed;
}

function loadThreshold(provider: Provider, env: ScriptEnv): number {
  const raw = (env.SEARCH_SIMILARITY_THRESHOLD ?? "").trim();
  if (raw) {
    const value = Number(raw);
    if (!Number.isFinite(value) || value < -1 || value > 1) {
      throw new Error(`SEARCH_SIMILARITY_THRESHOLD must be a number from -1 to 1; got "${raw}".`);
    }
    return value;
  }
  const evalSet = JSON.parse(fs.readFileSync(EVAL_FILE, "utf8")) as {
    thresholds: Record<Provider, number>;
  };
  return evalSet.thresholds[provider];
}

function buildEmbedder(provider: Provider, env: ScriptEnv): Embedder {
  if (provider === "test") return createTestEmbedder();
  const { token, accountId } = requireWorkersAiCredentials(
    env,
    ENV_FILE,
    "For offline benchmarking run `EMBEDDING_PROVIDER=test npm run eval:hybrid`.",
  );
  return createWorkersAiRestEmbedder(token, accountId);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const benchmark = loadBenchmark();
  const env = loadMergedEnv(ENV_FILE);
  const provider = providerFromEnv(env);
  const embedder = buildEmbedder(provider, env);
  assertSameEmbeddingModel(PROVIDER_MODELS[provider], embedder.model);
  const threshold = loadThreshold(provider, env);

  const databaseUrl = requireDatabaseUrl(env, "npm run eval:hybrid");
  const pool = new Pool({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 10000,
    query_timeout: 30000,
  });
  const db: TenantDatabase = {
    withTenant: (tenant, fn) => forTenant(pool, tenant, fn),
  };
  const tenant: Tenant = {
    userId: "hybrid-benchmark",
    orgId: "eval-sku-corp",
    role: "admin",
    tier: "shared",
  };

  try {
    const vectors = validateEmbeddingVectors(
      await embedder.embed(benchmark.products.map((product) => product.description)),
      benchmark.products.length,
      embedder.model,
    );
    await db.withTenant(tenant, async (client) => {
      await client.query(
        `INSERT INTO public.categories (org_id, category_id, category_name)
         VALUES (current_setting('app.tenant_id', true), $1, $2)
         ON CONFLICT (org_id, category_id) DO UPDATE SET category_name = EXCLUDED.category_name`,
        ["sku-cat", "SKU Category"],
      );
      for (let i = 0; i < benchmark.products.length; i++) {
        const product = benchmark.products[i]!;
        await client.query(
          `INSERT INTO public.products
             (org_id, product_id, product_name, category_id, unit_price, description, description_embedding)
           VALUES (current_setting('app.tenant_id', true), $1, $2, $3, $4, $5, $6::vector)
           ON CONFLICT (org_id, product_id) DO UPDATE
             SET product_name = EXCLUDED.product_name,
                 category_id = EXCLUDED.category_id,
                 unit_price = EXCLUDED.unit_price,
                 description = EXCLUDED.description,
                 description_embedding = EXCLUDED.description_embedding`,
          [
            product.productId,
            product.productName,
            "sku-cat",
            "10.00",
            product.description,
            toVectorLiteral(vectors[i]!),
          ],
        );
      }
    });

    console.log("Hybrid SKU benchmark (vector-only vs vector + full-text words):");
    console.log(`Model: ${embedder.model} (${embedder.provider})`);
    console.log(`Threshold: ${threshold}`);
    console.log("");

    let vectorHits = 0;
    let hybridHits = 0;
    for (const entry of benchmark.queries) {
      const queryVector = await embedQuery(embedder, entry.query);
      const vectorOnlyIds = await db.withTenant(tenant, async (client) => {
        const result = await client.query<{ product_id: string }>(
          `SELECT product_id
             FROM public.products
            WHERE org_id = current_setting('app.tenant_id', true)
              AND description IS NOT NULL
              AND description_embedding IS NOT NULL
              AND 1 - (description_embedding <=> $1::vector) >= $2
            ORDER BY description_embedding <=> $1::vector, product_id
            LIMIT 3`,
          [toVectorLiteral(queryVector), threshold],
        );
        return result.rows.map((row) => row.product_id);
      });
      const hybridMatches = await searchProducts(
        db,
        tenant,
        embedder,
        entry.query,
        threshold,
      );
      const hybridIds = hybridMatches.map((match) => match.productId);
      if (vectorOnlyIds.includes(entry.expectedProductId)) vectorHits++;
      if (hybridIds.includes(entry.expectedProductId)) hybridHits++;
      console.log(`Query: ${entry.query} (expected ${entry.expectedProductId})`);
      console.log(`  vector-only: ${vectorOnlyIds.join(", ") || "(none)"}`);
      console.log(
        `  hybrid:      ${
          hybridMatches
            .map(
              (match) =>
                `${match.productId} (similarity ${match.similarity.toFixed(3)}, wordMatch ${match.wordMatch})`,
            )
            .join(", ") || "(none)"
        }`,
      );
    }
    const total = benchmark.queries.length;
    console.log("");
    console.log(`Vector-only recall: ${vectorHits}/${total}`);
    console.log(`Hybrid recall: ${hybridHits}/${total}`);
    console.log(
      hybridHits > vectorHits
        ? "Decision: hybrid improved SKU recall; keep the full-text word-match path in find_products."
        : "Decision: hybrid did not improve SKU recall on this benchmark; keep find_products vector-only.",
    );
  } finally {
    await pool.end().catch(() => undefined);
  }
}

main().catch((err: unknown) => {
  console.error(`Hybrid benchmark failed: ${errorMessage(err)}`);
  process.exit(1);
});
