// Runs the fixed Step 08 retrieval question set against seeded company data.
//
//   EMBEDDING_PROVIDER=test DATABASE_URL=postgresql://... npm run eval:retrieval
//   npm run eval:retrieval                    real @cf/baai/bge-m3 via Workers AI REST
//   npm run eval:retrieval -- --threshold 0.3 override the threshold for tuning
//
// The script seeds each sample company into an isolated eval tenant
// (`eval-acme-corp`, `eval-globex-corp`) with the active embedder, runs the same
// tenant-scoped search path the search_sales_policy tool uses, prints each
// result plus found-in-top-three and correct-abstention totals, and exits
// non-zero when either total drops below the committed baseline in
// evals/retrieval.json. Eval rows are removed afterwards so test-embedder runs
// never overwrite the real demo companies' embeddings.
//
// Real runs read WORKERS_AI_API_TOKEN and WORKERS_AI_ACCOUNT_ID from the
// git-ignored .env.workers-ai file (or the shell), never CLOUDFLARE_API_TOKEN.
// Tests and CI set EMBEDDING_PROVIDER=test and need no network or Cloudflare
// login.

import { Pool } from "pg";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  assertSameEmbeddingModel,
  createTestEmbedder,
  type Embedder,
} from "../src/embeddings/embed.ts";
import { POLICY_COMPANIES, type SeedCompany } from "../src/embeddings/policies.ts";
import { seedCompanyContent } from "../src/embeddings/seed.ts";
import { searchPolicyPassages, type PolicyMatch } from "../src/search/retrieval.ts";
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
const EVAL_FILE = path.join(STEP_DIR, "evals", "retrieval.json");

const ExpectedAnswer = z.union([
  z.literal("abstain"),
  z.object({
    documentId: z.string().min(1),
    line: z.number().int().positive(),
  }),
]);

const RetrievalEvalSchema = z.object({
  version: z.literal(1),
  description: z.string().optional(),
  baseline: z.object({
    foundInTopThree: z.number().int().min(0).max(10),
    correctAbstentions: z.number().int().min(0).max(2),
  }),
  thresholds: z.object({
    test: z.number().min(-1).max(1),
    "workers-ai": z.number().min(-1).max(1),
  }),
  questions: z
    .array(
      z.object({
        id: z.string().min(1),
        company: z.string().min(1),
        query: z.string().min(3),
        expected: ExpectedAnswer,
      }),
    )
    .length(12),
});

type RetrievalEval = z.infer<typeof RetrievalEvalSchema>;
type EvalQuestion = RetrievalEval["questions"][number];
type ExpectedPolicyAnswer = z.infer<typeof ExpectedAnswer>;

type CompanyTarget = {
  company: SeedCompany;
  orgId: string;
  tenant: Tenant;
};

type QuestionOutcome = {
  question: EvalQuestion;
  answerable: boolean;
  passed: boolean;
  top: PolicyMatch | undefined;
  rank: number | undefined;
  label: string;
};

function parseArgs(argv: string[]): { help: boolean; threshold: number | undefined } {
  let help = false;
  let threshold: number | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--threshold") {
      const raw = argv[i + 1];
      if (raw === undefined) throw new Error("--threshold needs a number, for example --threshold 0.3.");
      threshold = parseThreshold(raw, "--threshold");
      i++;
    } else if (arg.startsWith("--threshold=")) {
      threshold = parseThreshold(arg.slice("--threshold=".length), "--threshold");
    } else {
      throw new Error(`Unknown argument "${arg}". Run with --help for usage.`);
    }
  }
  return { help, threshold };
}

function parseThreshold(raw: string, source: string): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value < -1 || value > 1) {
    throw new Error(`${source} must be a number from -1 to 1; got "${raw}".`);
  }
  return value;
}

function printHelp(): void {
  console.log(`Usage:
  npm run eval:retrieval
  npm run eval:retrieval -- --threshold 0.3
  npm run eval:retrieval -- --help

Environment / ${ENV_FILE} (git-ignored; shell variables win):
  EMBEDDING_PROVIDER=test        deterministic offline embedder (CI and local checks)
  EMBEDDING_PROVIDER=workers-ai  default; uses @cf/baai/bge-m3 via Workers AI REST
  WORKERS_AI_API_TOKEN=...       scoped Workers AI token (never CLOUDFLARE_API_TOKEN)
  WORKERS_AI_ACCOUNT_ID=...      Cloudflare account ID for the REST endpoint
  DATABASE_URL=postgres://...    tenant database connection (or TEST_DATABASE_URL)
  SEARCH_SIMILARITY_THRESHOLD=   optional threshold override

The question set is evals/retrieval.json (12 questions: 10 answerable, 2 expect
"abstain"). The committed baseline there makes the script exit non-zero if
found-in-top-three recall or correct abstentions drop.`);
}

function loadEvalSet(): RetrievalEval {
  const raw = JSON.parse(fs.readFileSync(EVAL_FILE, "utf8")) as unknown;
  const parsed = RetrievalEvalSchema.parse(raw);
  const companyNames = new Set(POLICY_COMPANIES.map((company) => company.name));
  const byCompany = new Map<string, EvalQuestion[]>();
  for (const question of parsed.questions) {
    if (!companyNames.has(question.company)) {
      throw new Error(
        `Question "${question.id}" names unknown company "${question.company}". ` +
          `Use one of: ${[...companyNames].join(", ")}.`,
      );
    }
    const list = byCompany.get(question.company) ?? [];
    list.push(question);
    byCompany.set(question.company, list);
  }
  if (new Set(parsed.questions.map((question) => question.id)).size !== parsed.questions.length) {
    throw new Error("Every question in evals/retrieval.json must have a unique id.");
  }
  for (const company of POLICY_COMPANIES) {
    const questions = byCompany.get(company.name) ?? [];
    if (questions.length !== 6) {
      throw new Error(`${company.name} must have exactly 6 questions; found ${questions.length}.`);
    }
    const answerable = questions.filter((question) => question.expected !== "abstain").length;
    const abstain = questions.filter((question) => question.expected === "abstain").length;
    if (answerable !== 5 || abstain !== 1) {
      throw new Error(
        `${company.name} must have 5 answerable questions and 1 abstain question; ` +
          `found ${answerable} answerable and ${abstain} abstain.`,
      );
    }
  }
  return parsed;
}

function companyTargets(): CompanyTarget[] {
  return POLICY_COMPANIES.map((company) => {
    const orgId = `eval-${company.key}-corp`;
    return {
      company,
      orgId,
      tenant: { userId: "retrieval-eval", orgId, role: "admin", tier: "shared" },
    };
  });
}

function resolveThreshold(
  evalSet: RetrievalEval,
  provider: Provider,
  env: ScriptEnv,
  argThreshold: number | undefined,
): { threshold: number; source: string } {
  if (argThreshold !== undefined) {
    return { threshold: argThreshold, source: "--threshold" };
  }
  const raw = (env.SEARCH_SIMILARITY_THRESHOLD ?? "").trim();
  if (raw) {
    return {
      threshold: parseThreshold(raw, "SEARCH_SIMILARITY_THRESHOLD"),
      source: "SEARCH_SIMILARITY_THRESHOLD",
    };
  }
  return {
    threshold: evalSet.thresholds[provider],
    source: `evals/retrieval.json thresholds.${provider}`,
  };
}

function buildEmbedder(provider: Provider, env: ScriptEnv): Embedder {
  if (provider === "test") return createTestEmbedder();
  const { token, accountId } = requireWorkersAiCredentials(
    env,
    ENV_FILE,
    "For offline evaluation run `EMBEDDING_PROVIDER=test npm run eval:retrieval`.",
  );
  return createWorkersAiRestEmbedder(token, accountId);
}

function formatExpected(expected: ExpectedPolicyAnswer): string {
  return expected === "abstain"
    ? "abstain"
    : `${expected.documentId} line ${expected.line}`;
}

function formatTop(match: PolicyMatch | undefined): string {
  if (!match) return "no match";
  return `${match.documentId} line ${match.line} (similarity ${match.similarity.toFixed(3)})`;
}

async function evaluateQuestion(
  db: TenantDatabase,
  tenant: Tenant,
  embedder: Embedder,
  question: EvalQuestion,
  threshold: number,
): Promise<QuestionOutcome> {
  const matches = await searchPolicyPassages(db, tenant, embedder, question.query, threshold);
  const top = matches[0];
  if (question.expected === "abstain") {
    const passed = matches.length === 0;
    return {
      question,
      answerable: false,
      passed,
      top,
      rank: undefined,
      label: passed ? "PASS (abstained)" : "FAIL (returned a passage)",
    };
  }
  const foundIndex = matches.findIndex(
    (match) =>
      match.documentId === question.expected.documentId &&
      match.line === question.expected.line,
  );
  const passed = foundIndex >= 0;
  const rank = passed ? foundIndex + 1 : undefined;
  const label = passed
    ? `PASS (rank ${rank})`
    : matches.length === 0
      ? "FAIL (abstained)"
      : "FAIL (expected line not in top three)";
  return { question, answerable: true, passed, top, rank, label };
}

async function cleanupEvalRows(db: TenantDatabase, targets: CompanyTarget[]): Promise<void> {
  for (const target of targets) {
    await db.withTenant(target.tenant, async (client) => {
      await client.query(
        `DELETE FROM public.policy_documents
          WHERE org_id = current_setting('app.tenant_id', true)`,
      );
    });
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const evalSet = loadEvalSet();
  const env = loadMergedEnv(ENV_FILE);
  const provider = providerFromEnv(env);
  const embedder = buildEmbedder(provider, env);
  assertSameEmbeddingModel(PROVIDER_MODELS[provider], embedder.model);
  const { threshold, source: thresholdSource } = resolveThreshold(
    evalSet,
    provider,
    env,
    args.threshold,
  );

  const databaseUrl = requireDatabaseUrl(env, "npm run eval:retrieval");
  const pool = new Pool({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 10000,
    query_timeout: 30000,
  });
  const db: TenantDatabase = {
    withTenant: (tenant, fn) => forTenant(pool, tenant, fn),
  };
  const targets = companyTargets();
  const targetByCompany = new Map(targets.map((target) => [target.company.name, target]));

  try {
    for (const target of targets) {
      await seedCompanyContent(db, target.tenant, target.company, embedder);
    }

    const outcomes: QuestionOutcome[] = [];
    for (const question of evalSet.questions) {
      const target = targetByCompany.get(question.company);
      if (!target) throw new Error(`No target found for ${question.company}.`);
      outcomes.push(
        await evaluateQuestion(db, target.tenant, embedder, question, threshold),
      );
    }

    console.log("Retrieval eval results:");
    for (const outcome of outcomes) {
      const { question, top, label } = outcome;
      console.log(
        `- [${label}] ${question.id} (${question.company}): "${question.query}"\n` +
          `    expected ${formatExpected(question.expected)}; top ${formatTop(top)}`,
      );
    }

    const answerable = outcomes.filter((outcome) => outcome.answerable);
    const abstain = outcomes.filter((outcome) => !outcome.answerable);
    const recall = answerable.filter((outcome) => outcome.passed).length;
    const correctAbstentions = abstain.filter((outcome) => outcome.passed).length;

    console.log("");
    console.log(`Model: ${embedder.model} (${embedder.provider})`);
    console.log(`Threshold: ${threshold} (${thresholdSource})`);
    console.log(
      `Found in top three: ${recall}/${answerable.length} ` +
        `(baseline ${evalSet.baseline.foundInTopThree}/${answerable.length})`,
    );
    console.log(
      `Correct abstentions: ${correctAbstentions}/${abstain.length} ` +
        `(baseline ${evalSet.baseline.correctAbstentions}/${abstain.length})`,
    );

    if (
      recall < evalSet.baseline.foundInTopThree ||
      correctAbstentions < evalSet.baseline.correctAbstentions
    ) {
      console.error(
        "Retrieval eval REGRESSED below the committed baseline in evals/retrieval.json.",
      );
      process.exitCode = 1;
    } else {
      console.log("Retrieval eval PASSED: metrics meet the committed baseline.");
    }
  } finally {
    await cleanupEvalRows(db, targets).catch((err: unknown) => {
      console.error(`Warning: could not clean up eval rows: ${errorMessage(err)}`);
    });
    await pool.end().catch(() => undefined);
  }
}

main().catch((err: unknown) => {
  console.error(`Retrieval eval failed: ${errorMessage(err)}`);
  process.exit(1);
});
