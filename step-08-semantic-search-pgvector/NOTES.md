Live /mcp URL: https://learn-mcp-step-08.noorulhuda682.workers.dev/mcp

# Step 08 notes: Search by Meaning with pgvector

## Final outcome

- **Deployed:** `learn-mcp-step-08` is live at `https://learn-mcp-step-08.noorulhuda682.workers.dev/mcp` (version `050b0793-80f0-474e-bbf5-b3ae8649cbe6`, redeployed 2026-12-22 with the tuned threshold). Hyperdrive configs `learn-mcp-step-08` and `learn-mcp-step-08-enterprise` are real (query caching disabled), remote D1 auth migrations are applied, and `BETTER_AUTH_SECRET`/`BETTER_AUTH_URL` are set as Worker secrets.
- **Real-model retrieval (measured 2026-12-22 on the Neon `step-08` branch with `@cf/baai/bge-m3`):** **10/10 answerable questions rank 1** (similarity 0.724–0.835), **2/2 off-topic questions abstain** at the tuned threshold **0.6** (off-topic top scores were 0.499 and 0.503, so the old 0.35 placeholder did not abstain). `DEFAULT_SIMILARITY_THRESHOLD` and `evals/retrieval.json` `thresholds.workers-ai` are now **0.6**.
- **Client tests (2026-12-22):** tested a **cited policy answer** and an **abstention** in **Claude and ChatGPT**; both worked. Each company's cited answer came from its own `discounts.md` document added through `add_policy_document`, and the off-topic question abstained.
- **Still to add by hand:** screenshots `claude.png` and `chatgpt.png` in this step folder, the project defence video link, the practice-question answers line (`Practice: ...`), and editing the reflection draft at the end of this file.
- **Known gap:** `find_products` semantic search has not been tested live because the signed-in companies' product rows have no `description`/`description_embedding` yet (`npm run embed` seeded the demo Acme/Globex rows; live companies currently match product codes/words only). Re-run `npm run embed` with `EMBED_ORG_IDS` set to the two real company IDs if the product-by-meaning check is needed.

## Stage 2 retrieval plan (planning only — no code yet)

### Plain-words concepts

- **Passage:** one short rule-sized piece of a policy document, stored as a row with its `document_id` and `line` number, so every answer can cite exactly where it came from.
- **Embedding:** a list of numbers made by a model to represent meaning; texts with similar meaning get similar lists of numbers.
- **1,024 dimensions:** `@cf/baai/bge-m3` returns vectors of exactly 1,024 numbers. The database column is `vector(1024)` so the column size matches the model; a mismatch fails loudly.
- **Cosine distance (`<=>`):** measures how far apart two vectors point. Smaller distance means closer in meaning. Similarity is computed as `1 - (embedding <=> query_embedding)`, so larger similarity is closer.
- **Threshold:** the minimum similarity accepted as a real policy match. It is tuned with the retrieval question set and recorded in `NOTES.md`.
- **Abstention:** when no passage clears the threshold, the tool returns no passages, `abstained: true`, and a message telling the model to say the company's policies do not cover the question and not to guess.
- **Same model rule:** passages and queries must be embedded with the same model (and the same test embedder in tests). Equal vector length does not make two different models' vector spaces comparable.

### 1. Tables and migration

New migration: `postgres/migrations/0005_semantic_search.sql`.

- Enable pgvector with `CREATE EXTENSION IF NOT EXISTS vector;`.
- Create `policy_documents`:
  - `org_id VARCHAR(64) NOT NULL`
  - `document_id VARCHAR(100) NOT NULL`
  - `title VARCHAR(200) NOT NULL`
  - `created_at` / `updated_at` timestamps
  - `PRIMARY KEY (org_id, document_id)` — company is in every key.
- Create `policy_passages`:
  - `org_id VARCHAR(64) NOT NULL`
  - `document_id VARCHAR(100) NOT NULL`
  - `line INTEGER NOT NULL CHECK (line > 0)`
  - `content TEXT NOT NULL`
  - `embedding vector(1024) NOT NULL`
  - `PRIMARY KEY (org_id, document_id, line)`
  - `FOREIGN KEY (org_id, document_id) REFERENCES policy_documents (org_id, document_id) ON DELETE CASCADE` — composite key prevents cross-company references.
- Alter `public.products`:
  - `description TEXT`
  - `description_embedding vector(1024)`
  - Sample product sentences are defined in the migration; because forced RLS hides products without `app.tenant_id`, `npm run embed` applies them per tenant inside `set_config('app.tenant_id', ...)` before embedding.
- **Forced RLS:** on `policy_documents` and `policy_passages`, `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, and one idempotent `FOR ALL` policy per table with both clauses:
  - `USING (org_id = current_setting('app.tenant_id', true))`
  - `WITH CHECK (org_id = current_setting('app.tenant_id', true))`
  - Reassert `products` RLS remains enabled/forced; its new columns inherit its existing `org_id` policy.
  - Grant the connector role only needed data access (select/insert/update/delete on policy tables) and revoke `TRUNCATE`.
- Apply the migration to **both** shared and enterprise/dedicated databases using the existing `npm run migrate` script (`DATABASE_URL` and `TENANT_DATABASE_URLS`). All tools run through `db.withTenant(tenant, ...)`, which routes shared → `HYPERDRIVE` and enterprise → `HYPERDRIVE_ENTERPRISE` and sets the tenant per transaction; search queries also keep the explicit `org_id` filter for defence in depth. No tool accepts a company ID.
- Initial searches use exact nearest-neighbour scans; HNSW index and `EXPLAIN` come later in Stage 8 once size warrants it.

### 2. Embedding setup

- Add the Workers AI binding `AI` in `wrangler.jsonc` and regenerate `worker-configuration.d.ts`.
- Add an `embed` helper calling `env.AI.run("@cf/baai/bge-m3", { text: [...] })`; validate every returned vector has exactly 1,024 finite numbers and fail loudly otherwise.
- Add a deterministic test embedder (stable token-hash/feature vector into 1,024 dimensions, normalized) selected by an environment variable, e.g. `EMBEDDING_PROVIDER=test`; set `EMBEDDING_PROVIDER: "test"` and `remoteBindings: false` in `vitest.config.mts` so tests/CI need no network or Cloudflare login. The same test embedder embeds both fixtures and test queries.
- `npm run embed` (local script): loads short numbered sales policies for two companies (discounts, returns, credit terms, with a lower discount limit for one company), sets product descriptions, embeds passages/product sentences with the real `bge-m3` model, and loads them under each tenant transaction. It reads `WORKERS_AI_API_TOKEN` from a git-ignored file such as `.env.workers-ai` (never `CLOUDFLARE_API_TOKEN`, never committed).
- Query and passages always use one active embedder/model (`bge-m3` in production and measured runs; test embedder in tests/CI), because similarity is only meaningful inside one model's vector space.

### 3. Three new tools

1. **`search_sales_policy`** (read-only):
   - Input: `{ query: string }` (required, trimmed, length-limited).
   - Embed the query, then inside the request's tenant transaction find up to 3 nearest passages by `embedding <=> $queryVector` for the signed-in company only. Return `document_id`, `line`, `content`, and similarity (`1 - distance`).
   - **Abstain design:** filter returned matches by similarity >= threshold. If no rows clear the threshold, return `abstained: true`, `passages: []`, and a message telling the model the policies do not cover the question and not to guess. Returned text tells the model to cite document and line. Include threshold/similarity metadata in structured content; structured content + short text summary.
2. **`find_products`** (read-only):
   - Input: `{ query: string }`.
   - Embed query, search `products.description_embedding` by cosine distance within the tenant, return up to 3 products above the product threshold with `product_id`, `product_name`, `description`, similarity, and a text instruction to use/cite the product description. Empty result with a clear no-match message when nothing clears the threshold; never search another company or read org from input.
3. **`add_policy_document`** (admin only):
   - Input: `document_id`, `title`, `content` with tight limits (ID pattern/length, max characters/rules); reject oversized/empty documents with a clear recoverable error before embedding.
   - Re-check the caller's current role from D1 (`currentRole`) right before writing; members and demoted admins get 403-style tool errors.
   - Split content into one passage per numbered rule with stable 1-based line numbers; embed all passages with the Worker `AI` binding and validate dimensions.
   - Atomic replacement: after embeddings succeed, one `db.withTenant` transaction replaces the company's existing document and its cascaded passages with the new document + passages. Any error rolls back, leaving the previous version intact.
   - Annotations: not read-only, `destructiveHint: true` (replaces previous version), idempotent for same input, `openWorldHint: false`. Return structured summary (`document_id`, `title`, `lineCount`, `replaced`).

All tool inputs/outputs use Zod 4 `z.object(...)` schemas, set annotations correctly, return structured content plus a short text summary, and use recoverable errors.

### 4. Retrieval eval and CI gate

- `evals/retrieval.json`: 12 questions total, 6 per company (two companies): 5 answerable questions per company with expected `document_id` + `line`, and 1 off-topic question per company expected to `abstain` (10 answerable + 2 abstain).
- `npm run eval:retrieval` runs the same tenant-scoped retrieval path against seeded eval data for both companies and reports:
  - **found-in-top-three** for answerable questions (expected document + line appears in top 3 above threshold), and
  - **correct abstentions** for off-topic questions (tool returns `abstained: true`).
- CI runs it with the deterministic test embedder (no network/login) and fails the build (non-zero exit) if either metric drops below the committed baseline. The measured local run uses the real `bge-m3` model to tune the similarity threshold and records found-in-top-three, abstention results, and the chosen threshold in `NOTES.md`.

## Stage 3 progress: pgvector migration

- Added `postgres/migrations/0005_semantic_search.sql`:
  - `CREATE EXTENSION IF NOT EXISTS vector;`
  - `policy_documents` (`org_id`, `document_id`, `title`, timestamps, PK `(org_id, document_id)`).
  - `policy_passages` (`org_id`, `document_id`, `line > 0`, `content`, `embedding vector(1024) NOT NULL`, PK `(org_id, document_id, line)`, composite FK `(org_id, document_id)` → `policy_documents` with `ON DELETE CASCADE`).
  - `products.description TEXT` and `products.description_embedding vector(1024)` (nullable for existing rows; filled per tenant in Stage 4 because forced RLS hides rows without `app.tenant_id`).
  - Forced RLS (`ENABLE` + `FORCE`) on `policy_documents` and `policy_passages`; idempotent `FOR ALL` policies with both `USING` and `WITH CHECK` on `org_id = current_setting('app.tenant_id', true)`. `products` forced RLS reasserted; its new columns inherit its existing policy.
  - Neon-compatible guarded role statements (`insufficient_privilege OR SQLSTATE '42501' OR undefined_object`), `NOBYPASSRLS` reasserted, least-privilege `SELECT, INSERT, UPDATE, DELETE` grants on the two policy tables to `connector_no_bypassrls` and `db_owner`, and `TRUNCATE` revoked.
- `scripts/run-migrations.ts` applies every sorted `.sql` file from `postgres/migrations/` to the shared database (`DATABASE_URL`) and each dedicated enterprise database (`TENANT_DATABASE_URLS`), so `0005_semantic_search.sql` is included automatically; the header comment now documents this.
- Local test database `learn_mcp_step_08_test` has migrations `0001_business_schema`, `0003_rls_policies`, `0004_company_settings` and `0005_semantic_search` recorded in `public.schema_migrations`. `vitest.config.mts` notes that the local test DB needs every `postgres/migrations/*.sql` applied.
- Verification:
  - `npm run migrate` applied `0005_semantic_search` to both the shared local DB and a temporary second database representing an enterprise/dedicated target; temporary database dropped afterward.
  - Re-running `npm run migrate` skipped all 4 applied versions; re-applying `0005_semantic_search.sql` directly with psql also succeeded (idempotent).
  - Confirmed vector extension `0.8.6`; forced RLS (`relrowsecurity` and `relforcerowsecurity` true) on `policy_documents`, `policy_passages` and `products`; `connector_no_bypassrls` and `db_owner` have `rolbypassrls = false`; connector and owner have `SELECT/INSERT/UPDATE/DELETE` but not `TRUNCATE` on both policy tables.
  - Transaction test as `connector_no_bypassrls`: company A sees its own 1 document and 1 passage; inserting for company B under company A's setting fails with SQLSTATE `42501`; with no `app.tenant_id` set, 0 rows are visible; deleting the document cascades its passage to 0.
- Stage 3 gate passed: `npm run typecheck` succeeded and `npx vitest run` passed (15 test files, 101 tests).

## Stage 4 progress: AI binding, embeddings and seed policies

- Added the Workers AI binding `"ai": { "binding": "AI" }` to `wrangler.jsonc` (keeping `compatibility_date` at `2026-12-15`, the D1/KV IDs and the Hyperdrive TODO placeholders unchanged) and regenerated `worker-configuration.d.ts` with `npm run typecheck`; `Env` now includes `AI: Ai`.
- Added `src/embeddings/embed.ts`:
  - `EMBEDDING_MODEL = "@cf/baai/bge-m3"` and `EMBEDDING_DIMENSIONS = 1024`.
  - `embedWithWorkersAi()` calls the Worker's `AI` binding in batches of 32 and validates every returned vector with `validateEmbeddingVectors()`: each vector must have exactly 1,024 finite numbers, and the vector count must match the input count. Any mismatch throws `EmbeddingDimensionError` (loud failure, never stores a malformed vector).
  - `createEmbedder(env)` selects the real Workers AI embedder by default, or the deterministic test embedder when `EMBEDDING_PROVIDER=test`. Unknown providers and a missing `AI` binding fail with a clear message.
  - `createTestEmbedder()` hashes normalized word tokens (and adjacent word pairs) into 1,024 buckets with two FNV-1a hashes and L2-normalizes the vector, so it is deterministic across Workers, Node and CI runs with no network or Cloudflare login.
  - `assertSameEmbeddingModel(passageModel, queryModel)` throws `EmbeddingModelMismatchError` if the two sides differ.
- Configured `vitest.config.mts` with `remoteBindings: false` and the `EMBEDDING_PROVIDER: "test"` binding, so unit tests and CI need no remote Workers AI/Hyperdrive binding, no network and no Cloudflare login.
- Added `src/embeddings/policies.ts`:
  - Two companies, Acme Distributors (`acme-corp` by default, standard new-customer discount limit **10%**) and Globex Retail (`globex-corp` by default, limit **15%**). Each has three short documents (`discounts.md`, `returns.md`, `credit-terms.md`) as numbered rules, three rules per document (9 passages per company).
  - `splitNumberedRules()` returns one passage per numbered rule with stable 1-based line numbers and rejects unnumbered/empty documents.
  - `SAMPLE_PRODUCT_DESCRIPTIONS` gives each sample product one plain descriptive sentence (including `vaccine-cooler`, for the cold-storage example); existing matching product rows get the description and its embedding per tenant.
- Added `src/embeddings/seed.ts` and `npm run embed` (`scripts/embed.ts`):
  - Embeds all passages and product descriptions before opening any database transaction, then writes each company's rows inside `TenantDatabase.withTenant()` / `forTenant()` (`set_config('app.tenant_id', ..., true)`), so forced RLS only accepts that company's rows. Policy documents are replaced atomically (delete document cascades passages, then insert), so reruns are idempotent; matching product rows get `description` and `description_embedding`.
  - Real runs read `WORKERS_AI_API_TOKEN` and `WORKERS_AI_ACCOUNT_ID` from git-ignored `.env.workers-ai` (root `.gitignore` already ignores `.env.*`) or the shell and call the Workers AI REST endpoint with `@cf/baai/bge-m3`. The script never reads `CLOUDFLARE_API_TOKEN` (Wrangler's deploy token), and the error message says so.
  - No-token modes: `npm run embed -- --dry-run` previews companies, documents, passages and product descriptions without network or writes; `EMBEDDING_PROVIDER=test` uses the deterministic test embedder locally. A real run with no token fails clearly (verified).
  - `EMBED_ORG_IDS=<org-a>,<org-b>` optionally maps the two sample policy sets to real Better Auth company IDs; otherwise the defaults `acme-corp,globex-corp` are used. The connection comes from `DATABASE_URL` or `TEST_DATABASE_URL`.
  - Verified dry-run, `--help`, missing-token failure, and a `EMBEDDING_PROVIDER=test` seed against local Postgres (3 documents and 9 passages per company; test rows cleaned up afterward). The measured real `bge-m3` run still waits on a `WORKERS_AI_API_TOKEN`/account ID and the Neon `step-08` database URL.
- Added tests:
  - `test/embeddings/embed.test.ts`: 1,024-dimension/finite/count guards, deterministic normalized test embedder and ranking sanity check, test-runtime binding, unknown provider, and same-model consistency check.
  - `test/embeddings/policies.test.ts`: numbered-rule splitting/errors, two companies' documents, and 10% < 15% discount limits.
  - `test/embeddings/seed.test.ts`: per-tenant seeding of passages and product descriptions, 1,024 dimensions, cross-tenant filter returns no rows under forced RLS, and idempotent rerun.

### Why query and passage embeddings must use the same model

An embedding model defines its own coordinate space: its 1,024 numbers only mean something relative to vectors produced by that same model (and same version/provider). Two different models can both return 1,024-dimension vectors, but their axes are unrelated, so cosine distance between a query embedded by model B and a passage embedded by model A is meaningless. That is why passages and search questions must both use `@cf/baai/bge-m3` in production (and both use the deterministic test embedder in tests/CI), why the seed script logs and asserts its model, and why `assertSameEmbeddingModel()` exists. If the model ever changes, every stored passage embedding must be regenerated before searching again.

## Stage 5 progress: read-only search tools

- Added `src/search/retrieval.ts`:
  - `MAX_SEARCH_RESULTS = 3` and `DEFAULT_SIMILARITY_THRESHOLD = 0.35` at this stage (later tuned to **0.6** with real `bge-m3` scores; see Stage 7 final section) — a named constant, not a tool argument, so the model cannot lower it. `resolveSimilarityThreshold(env)` allows an optional `SEARCH_SIMILARITY_THRESHOLD` environment override for tuning and logs/ignores malformed values.
  - `embedQuery()` embeds the question with the active embedder and runs the same 1,024-number validation guard used for stored passages.
  - `searchPolicyPassages()` and `searchProducts()` run inside `db.withTenant(tenant, ...)`, filter explicitly on `org_id = current_setting('app.tenant_id', true)` in addition to forced RLS, compute `similarity = 1 - (embedding <=> $1::vector)`, keep only rows at or above the threshold, and return at most 3 ordered by similarity.
  - `toVectorLiteral()` formats the validated vector for pgvector's `$1::vector` parameter.
- Added `src/tools/search-sales-policy.ts` (`search_sales_policy`, `readOnlyHint: true`, `openWorldHint: false`):
  - Takes only `query` (3–500 characters after trimming); company and user come strictly from the verified `Tenant`.
  - Returns up to 3 passages with `documentId`, `title`, `line`, `content`, `similarity` and a ready-made `citation` (`<title> (<documentId>) line <line>`), plus a `message` telling the model to cite each passage that way and quote only the returned rule text.
  - When no passage clears the threshold it returns `abstained: true`, `matches: []` and a message instructing the model to say the company's sales policies do not cover the question and not to guess.
  - An embedding failure returns a recoverable tool error and is logged as `org:<orgId>:search_sales_policy ...`; other failures use `databaseFailure`.
- Added `src/tools/find-products.ts` (`find_products`, `readOnlyHint: true`, `openWorldHint: false`):
  - Takes only `query`; searches only rows with both `description` and `description_embedding`, scoped to the signed-in company, and returns up to 3 products (`productId`, `productName`, `categoryId`, `unitPrice`, `description`, `similarity`, `citation`) with catalogue/source guidance.
  - A query with no match returns `matches: []` and a message telling the model no matching products were found and not to invent products or prices.
- Wired `env` (the AI binding and test provider switch) through `src/index.ts` → `createServer(notify, tenant, db, env)` → both tools; `createEmbedder(env)` is called per tool invocation, so tests automatically use `EMBEDDING_PROVIDER=test` and production uses `@cf/baai/bge-m3`.
- Updated `vitest.config.mts` with `SEARCH_SIMILARITY_THRESHOLD: "0.3"` for the deterministic test embedder. Measured scores with the test embedder: relevant questions 0.35–0.67, unrelated questions below 0.20, so 0.3 separates them cleanly (production's default was later measured at 0.6 with the real model).
- Added tests:
  - `test/search/policy-search.test.ts` (4): matching rule with document/line/citation and text guidance; Acme gets its 10% rule and Globex its 15% rule for the same question (plus 30 vs 45 day returns) with neither response containing the other company; abstention for an unrelated question (`abstained: true`, empty matches, "do not cover" message); a company with no policies abstains rather than reading another company's data.
  - `test/search/product-search.test.ts` (3): finds a product by description with citation and price; Acme searching for Globex's espresso machine returns `matches: []` and never mentions it; explicit empty result when no product matches.
  - `test/contract.test.ts` and `test/auth.test.ts`: tool lists now include `search_sales_policy` and `find_products`, and both are checked for `readOnlyHint: true`, `openWorldHint: false`, no `destructiveHint`, and a title.
- Added `test/search/fixtures.ts` to seed sample policies/product descriptions into a test company with the deterministic test embedder.

## Stage 6 progress: admin-only `add_policy_document`

- Added `src/policies/documents.ts`:
  - Limits exported as constants: `MAX_POLICY_DOCUMENT_ID_CHARS = 64` (with `POLICY_DOCUMENT_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/`), `MAX_POLICY_TITLE_CHARS = 120`, `MAX_POLICY_DOCUMENT_CHARS = 12_000`, `MAX_POLICY_RULES = 100`, `MAX_POLICY_RULE_CHARS = 1_000`.
  - `PolicyDocumentError` carries recoverable input problems; `validatePolicyDocumentInput()` and `parsePolicyDocumentRules()` enforce the limits and turn `PolicyDocumentFormatError` into a clear message with the "one numbered rule per line" hint.
  - `assertCurrentAdmin(authDb, tenant)` re-reads the caller's role from D1 with `currentRole()` on every write and throws `AdminRequiredError` unless the current role is `admin`.
  - `preparePolicyDocument()` validates, splits with `splitNumberedRules()` (one passage per rule, stable 1-based lines) and embeds all rules **before** opening any transaction; `validateEmbeddingVectors()` enforces exactly 1,024 finite numbers per vector and the expected count.
  - `replacePolicyDocument()` runs inside one `db.withTenant(tenant, ...)` transaction: checks whether the document ID exists, deletes the old document (composite FK cascades its passages, so no stale lines remain), inserts the document and its passages with `org_id = current_setting('app.tenant_id', true)`, and returns `{ documentId, title, replaced, ruleCount, lines, model }`. If any step fails the transaction rolls back and the old version stays intact.
  - `addPolicyDocument()` orchestrates the whole write: current-role check before embedding (so non-admins spend no embedding call), prepare/embed, current-role check again right before the write (so a demotion during embedding is caught), then the atomic replacement.
- Added `src/embeddings/embed.ts` `expectedEmbeddingModel(env)` so the write path can assert with `assertSameEmbeddingModel(expectedEmbeddingModel(env), embedder.model)` that stored passages use the same model search questions will use.
- Added `src/tools/add-policy-document.ts` (`add_policy_document`):
  - Strict Zod 4 input: `documentId` (1–64 chars, lowercase pattern), `title` (1–120 chars), `content` (1–12,000 chars) with clear custom messages; structured output `{ documentId, title, replaced, ruleCount, lines, model }`.
  - Fast `tenant.role !== "admin"` check returns `403 Forbidden: add_policy_document is for company admins only.` before any database or embedding work; the D1 re-check returns the "role no longer allows" 403 for a demoted/removed admin.
  - `PolicyDocumentError` returns the message plus "Nothing was written; the existing policy documents are unchanged."; `EmbeddingError` returns a recoverable message and logs `org:<orgId>:add_policy_document ...`; other failures use `databaseFailure`.
  - Annotations: `readOnlyHint: false`, `destructiveHint: true` (replacement deletes the old document and passages), `idempotentHint: true` (repeating the same write replaces it with the same result), `openWorldHint: false`.
  - The description explains the numbered-rule format, the roles, the limits and that replacing a document removes its old passages.
- Registered the tool in `src/server.ts`; updated `test/contract.test.ts` (tool list plus annotation assertions) and `test/auth.test.ts` (tool list).
- Added `test/policies/add-policy-document.test.ts` (5 tests):
  - member gets 403 and no rows are written; a demoted admin's next request gets 403;
  - a direct service call with a stale `role: "admin"` tenant after D1 demotion throws `AdminRequiredError` and writes nothing (proves the DB re-check);
  - oversized content (Zod limit), a rule over 1,000 characters, 101 rules, unnumbered lines and an invalid `documentId` each return a recoverable error and leave the company with zero documents;
  - admin creates a 3-rule document (1,024-dimension passages, structured output `replaced: false`), replaces it with a 2-rule version (`replaced: true`, old line 3 gone, title updated), and a failed replacement leaves the previous version intact and searchable;
  - Acme and Globex both add `discounts.md`; replacing Acme's leaves Globex's 3 passages and title untouched, and each company's `search_sales_policy` cites only its own rule.

## Stage 7 progress: retrieval eval, CI gate and hybrid SKU check

### Eval set and script

- Added `evals/retrieval.json` (version 1): exactly 12 questions, 6 per company (Acme Distributors and Globex Retail) — 5 answerable in a user's own words with an expected `documentId` and `line`, and 1 off-topic question expected to `"abstain"`. It also holds the committed baseline (`foundInTopThree: 10`, `correctAbstentions: 2`) and provider thresholds (`test: 0.3`, `workers-ai: 0.6` after real-model tuning).
- Added `scripts/eval-retrieval.ts` and `npm run eval:retrieval`:
  - Loads `.env.workers-ai` (git-ignored) with shell variables winning; selects the active embedder: `EMBEDDING_PROVIDER=test` uses the deterministic offline test embedder, otherwise real `@cf/baai/bge-m3` through the Workers AI REST endpoint using `WORKERS_AI_API_TOKEN` and `WORKERS_AI_ACCOUNT_ID` (never `CLOUDFLARE_API_TOKEN`).
  - Seeds the sample policies into isolated eval tenants `eval-acme-corp` and `eval-globex-corp` (never the real demo companies, so test-embedder runs cannot overwrite real embeddings), then runs the same `searchPolicyPassages()` path the `search_sales_policy` tool uses.
  - Threshold comes from `--threshold`, then `SEARCH_SIMILARITY_THRESHOLD`, then `evals/retrieval.json` `thresholds[provider]`. Reports each question's pass/fail and top match, the active model, the threshold and its source, found-in-top-three `/10`, and correct abstentions `/2`.
  - Exits 0 when both metrics meet the committed baseline and exits 1 when either drops below it (regression check: `--threshold 0.99` produced 0/10 recall, 2/2 abstentions, exit code 1). Missing Workers AI credentials fail clearly before any DB or network work (verified).
  - Removes its eval policy documents afterward (cascade removes passages; verified 0 eval documents and 0 eval passages remain).
- Shared script helpers moved to `scripts/lib/embedding-script.ts` (env parsing, provider selection, Workers AI REST embedder, credential/database URL checks) and reused by `scripts/embed.ts`, `scripts/eval-retrieval.ts`, and `scripts/benchmark-hybrid.ts`. Re-verified `npm run embed -- --dry-run` and a local `EMBEDDING_PROVIDER=test npm run embed` run with isolated org IDs (3 documents / 9 passages per company).

### Test-embedder eval results (threshold 0.3)

| Company           | Question id                   | Question                                                                                                 | Expected                 | Result                            |
| ----------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------ | --------------------------------- |
| Acme Distributors | `acme-discount-standard`      | What is the standard discount for a new customer?                                                        | `discounts.md` line 1    | Pass, rank 1 (similarity 0.530)   |
| Acme Distributors | `acme-discount-volume`        | We have an order of 600 units. Can a sales manager approve a larger discount?                            | `discounts.md` line 2    | Pass, rank 1 (similarity 0.396)   |
| Acme Distributors | `acme-return-opened`          | A customer opened the goods and found them defective. How many days after delivery can they return them? | `returns.md` line 2      | Pass, rank 1 (similarity 0.448)   |
| Acme Distributors | `acme-credit-late-interest`   | What interest charge applies when a payment is late?                                                     | `credit-terms.md` line 2 | Pass, rank 1 (similarity 0.495)   |
| Acme Distributors | `acme-credit-review`          | How often are credit limits reviewed?                                                                    | `credit-terms.md` line 3 | Pass, rank 1 (similarity 0.514)   |
| Acme Distributors | `acme-off-topic`              | How do I reset my password for the customer portal?                                                      | `abstain`                | Pass, abstained (top score 0.151) |
| Globex Retail     | `globex-discount-standard`    | What standard discount can a salesperson offer a new customer?                                           | `discounts.md` line 1    | Pass, rank 1 (similarity 0.459)   |
| Globex Retail     | `globex-discount-approval`    | Any discount above the standard limit needs written approval from whom?                                  | `discounts.md` line 3    | Pass, rank 1 (similarity 0.431)   |
| Globex Retail     | `globex-return-unopened`      | How long is the return window for unopened goods?                                                        | `returns.md` line 1      | Pass, rank 1 (similarity 0.375)   |
| Globex Retail     | `globex-return-damaged`       | If a shipment is damaged or short, how quickly must photos be submitted?                                 | `returns.md` line 3      | Pass, rank 1 (similarity 0.522)   |
| Globex Retail     | `globex-credit-late-interest` | What monthly interest is charged on late payments?                                                       | `credit-terms.md` line 2 | Pass, rank 1 (similarity 0.554)   |
| Globex Retail     | `globex-off-topic`            | What is the company's policy on employee annual leave?                                                   | `abstain`                | Pass, abstained (top score 0.056) |

- Active model on this run: `test-deterministic-bge-m3-1024` (test). Threshold: **0.3**, chosen for the test embedder because all 10 answerable questions score 0.375–0.554 while the two off-topic questions peak at 0.151 and 0.056.
- Baseline numbers recorded in `evals/retrieval.json`: **found in top three 10/10**, **correct abstentions 2/2**.
- **Real `@cf/baai/bge-m3` tuning (done 2026-12-22):** measured on the Neon `step-08` branch with `.env.workers-ai` credentials — see the table below. At the earlier placeholder threshold 0.35, recall was 10/10 but abstentions were 0/2 (off-topic questions scored 0.499 and 0.503). Raising the threshold to **0.6** gives **10/10 found in top three** and **2/2 correct abstentions** (exit 0). `DEFAULT_SIMILARITY_THRESHOLD` and `evals/retrieval.json` `thresholds.workers-ai` were updated from 0.35 to **0.6**, and the Worker was redeployed.

### Real-model eval results (`@cf/baai/bge-m3`, threshold 0.6)

Measured 2026-12-22 with `DATABASE_URL=<Neon step-08 branch> npm run eval:retrieval`:

| Company           | Question id                   | Expected                 | Result                              |
| ----------------- | ----------------------------- | ------------------------ | ----------------------------------- |
| Acme Distributors | `acme-discount-standard`      | `discounts.md` line 1    | Pass, rank 1 (similarity 0.724)     |
| Acme Distributors | `acme-discount-volume`        | `discounts.md` line 2    | Pass, rank 1 (similarity 0.761)     |
| Acme Distributors | `acme-return-opened`          | `returns.md` line 2      | Pass, rank 1 (similarity 0.817)     |
| Acme Distributors | `acme-credit-late-interest`   | `credit-terms.md` line 2 | Pass, rank 1 (similarity 0.820)     |
| Acme Distributors | `acme-credit-review`          | `credit-terms.md` line 3 | Pass, rank 1 (similarity 0.818)     |
| Acme Distributors | `acme-off-topic`              | `abstain`                | Pass, abstained (top score 0.499)   |
| Globex Retail     | `globex-discount-standard`    | `discounts.md` line 1    | Pass, rank 1 (similarity 0.756)     |
| Globex Retail     | `globex-discount-approval`    | `discounts.md` line 3    | Pass, rank 1 (similarity 0.761)     |
| Globex Retail     | `globex-return-unopened`      | `returns.md` line 1      | Pass, rank 1 (similarity 0.749)     |
| Globex Retail     | `globex-return-damaged`       | `returns.md` line 3      | Pass, rank 1 (similarity 0.835)     |
| Globex Retail     | `globex-credit-late-interest` | `credit-terms.md` line 2 | Pass, rank 1 (similarity 0.827)     |
| Globex Retail     | `globex-off-topic`            | `abstain`                | Pass, abstained (top score 0.503)   |

- Chosen threshold: **0.6** — answerable questions score 0.724–0.835, off-topic questions peak at 0.503, so 0.6 sits in the gap.
- Committed baseline unchanged: **found in top three 10/10**, **correct abstentions 2/2**. CI runs the same script with `EMBEDDING_PROVIDER=test` at 0.3 (no network or Cloudflare login).

### CI gate

- Added root workflow `.github/workflows/step-08-retrieval-eval.yml` (the repo had no existing workflows): runs on pushes and pull requests touching `step-08-semantic-search-pgvector/**` or the workflow file.
- It starts a `pgvector/pgvector:pg17` service, installs Node 26, creates/updates the least-privilege `connector_no_bypassrls` login role, applies all migrations as the Postgres superuser (`npm run migrate`), then runs `EMBEDDING_PROVIDER=test npm run eval:retrieval` with `WORKERS_AI_API_TOKEN`/`WORKERS_AI_ACCOUNT_ID` cleared. No network access, Workers AI call, or Cloudflare login is needed; a regression below baseline fails the job.
- YAML parsed successfully with a local YAML parser. The full workflow sequence was simulated against a fresh local Postgres database: create/update `connector_no_bypassrls`, apply all 4 migrations as superuser (`npm run migrate`), then run `EMBEDDING_PROVIDER=test npm run eval:retrieval` as the connector role — it passed 10/10 recall and 2/2 abstentions with exit 0 (temporary database dropped afterward).

### Hybrid search benchmark: words beside meaning

- Added `evals/hybrid-sku.json` with 3 products and 3 exact product-code queries (`SKU-4471-B`, `SKU-2290-K`, `SKU-8815-M`). The product descriptions deliberately do not contain the SKU code, matching real catalogues where a code lives in `product_id`.
- Added `scripts/benchmark-hybrid.ts` and `npm run eval:hybrid`, which upserts the 3 products into the isolated tenant `eval-sku-corp` and compares:
  - **Vector-only:** `1 - (description_embedding <=> query) >= threshold` on description embeddings, top 3.
  - **Hybrid:** the same vector condition **OR** PostgreSQL full-text match on `product_id`, `product_name`, and `description` (`to_tsvector('simple', ...) @@ websearch_to_tsquery('simple', query)`), with word matches ranked before vector matches.
- Measured with the test embedder at threshold 0.3: **vector-only recall 0/3**, **hybrid recall 3/3** (each exact SKU returned with `similarity 0.000` and `wordMatch: true`). Because the benchmark measured a clear improvement, hybrid search was kept.
- Implemented in `src/search/retrieval.ts`: `ProductMatch` now includes `wordMatch`, and `searchProducts()` runs one tenant-scoped query returning rows where `similarity >= threshold OR word_match`, ordered by `word_match DESC, similarity DESC, product_id` with `LIMIT 3`. It still runs inside `db.withTenant()` with explicit `org_id = current_setting('app.tenant_id', true)` alongside forced RLS, so word matches never cross companies.
- Updated `src/tools/find-products.ts`: tool title/description/output now mention product-code/word matching; `wordMatch` is returned in structured content, and the message notes how many matches came from product code or words.
- Added `seedProductsWithDescriptions()` to `test/search/fixtures.ts` and a `test/search/product-search.test.ts` case proving an exact SKU is found by full-text words even when vector similarity is below threshold, that the top result is the exact SKU, and that the same SKU in another company stays isolated.
- Real-model confirmation (done 2026-12-22 on the Neon `step-08` branch): `npm run eval:hybrid` with `@cf/baai/bge-m3` at threshold 0.35 measured **vector-only recall 3/3** and **hybrid recall 3/3** — the real model already ranks the right SKU first by meaning (similarity 0.451, 0.417, 0.412), and hybrid still ranks each exact SKU first with `wordMatch: true`. Hybrid is neutral here (no gain, no harm), so the implemented hybrid `find_products` stays; the benchmark's own decision line suggests vector-only for this set, which is worth revisiting if a bigger product-code set ever shows hybrid costing anything.

## Stage 8: indexes, cost, deploy and test (code and notes complete; deploy pending)

### HNSW migration and query shape

- Added `postgres/migrations/0006_semantic_search_hnsw.sql` (applied to local `learn_mcp_step_08_test` as migration `0006_semantic_search_hnsw`, and verified on a fresh temporary database):
  - `idx_policy_passages_embedding_hnsw` on `public.policy_passages` using `hnsw (embedding vector_cosine_ops)` with `m = 16, ef_construction = 64`; idempotent with `CREATE INDEX IF NOT EXISTS`.
  - No HNSW index on `products.description_embedding` (see Products below).
- Updated `searchPolicyPassages()` in `src/search/retrieval.ts` so the query can actually use an HNSW index:
  - It now selects the nearest passages in a `MATERIALIZED` CTE ordered directly by `p.embedding <=> $1::vector` (plus `document_id, line` for stable ties) with `LIMIT 3`, then applies the similarity threshold and ordering outside the CTE. The old `ORDER BY similarity DESC` was an expression sort, not the distance ordering an HNSW index provides. Filtering after the top-3 is equivalent because similarity decreases monotonically with distance: if any of the top 3 is below the threshold, every farther row is too.
  - It sets `hnsw.iterative_scan = strict_order` inside the tenant transaction. In a shared database the HNSW index spans all companies and pgvector applies the `org_id`/RLS filter after scanning candidates; iterative scan keeps fetching until enough of this company's rows arrive, and `strict_order` preserves exact nearest-distance order. PostgreSQL ignores it when it chooses the exact org-scoped scan.
- Verified the new query returns the same result as the old query on the sample policy (`discounts.md` line 1, similarity 1.000) and that all Stage 5-7 tests plus the retrieval eval still pass.
- Local EXPLAIN/test database sizes at Stage 8: 1,167 policy passages (about 9 per demo/test company), 390 documents, 283 products (107 with embeddings), local PG 18.6 with pgvector 0.8.6.

### EXPLAIN: no vector index at this size

Run as the signed-in test company (`org_id = 0twPawhlkv7sE84W79sBmUTbxZmKhVq1`, 9 passages) inside a tenant transaction with `hnsw.iterative_scan = strict_order`:

- **Before the HNSW migration** (index dropped in a rolled-back transaction), `EXPLAIN (ANALYZE, BUFFERS)` for the new query:
  `CTE Scan` on `nearest` -> `Limit` -> `Sort (top-N heapsort)` -> `Nested Loop` -> `Bitmap Heap Scan on policy_passages` -> `Bitmap Index Scan using pk_policy_passages` (actual 9 rows), joined to `policy_documents` via `Bitmap Index Scan using pk_policy_documents`; execution 0.128 ms.
- **After the HNSW migration, default planner**: the same shape, still `Bitmap Index Scan using pk_policy_passages` + top-N sort, **no HNSW index scan**; execution 0.090 ms. Even with `enable_seqscan = off` and `enable_bitmapscan = off`, the planner picked `Index Scan on policy_passages using pk_policy_passages` rather than HNSW, because this company has only 9 candidate rows and the exact primary-key scan is far cheaper.
- **Conclusion at this size:** search does **not** use a vector index; it uses the exact company-prefixed primary key to read the company's few passages, then sorts them by distance. That is fast, exact and tenant-scoped. The HNSW index is built and ready for a table/tenant that grows, but the planner correctly leaves it unused while it is not worth it.
- **When HNSW starts to matter** (local temporary-table benchmark using copied test embeddings, not production data):
  - 10,503 rows belonging to a single tenant: with HNSW, `Index Scan using bench_single_hnsw` took **0.513 ms**; without HNSW, `Seq Scan` + top-N sort took **65.451 ms** (HNSW chosen by the default planner).
  - 10,503 rows across 100 tenants (about 105 rows each): the default planner chose `Bitmap Index Scan using bench_multi_pkey` + `Bitmap Heap Scan` + top-N sort in **1.514 ms**, not HNSW, because the company filter is still selective.
  - Rule of thumb: the exact company/key scan plus sorting wins for hundreds of rows per company; HNSW starts to matter once the rows examined per query reaches the low thousands or more (a large company's passage set, or a dedicated enterprise database). The planner decides from table statistics/cost; re-run `EXPLAIN (ANALYZE, BUFFERS)` after seeding real data.
  - Multitenancy caveat (pgvector docs): one approximate index shared by many tenants lets one tenant's vectors affect another tenant's recall and speed. Setting `hnsw.iterative_scan = strict_order` mitigates post-filter recall loss in the shared table; enterprise companies already have a separate database and index. If a shared-table company grows very large, consider partitioning or moving it to the enterprise tier. HNSW is approximate, so recall may drop slightly compared with exact scans; the retrieval eval threshold/recall remain the check.

### Why products.description_embedding has no HNSW index yet

- `find_products` uses one hybrid query: it returns rows where `similarity >= threshold OR word_match` and orders by `word_match DESC, similarity DESC, product_id`. Because of the full-text `OR` and the word-match-first ordering, PostgreSQL must inspect candidate rows rather than walk a distance-ordered HNSW index.
- Local `EXPLAIN (ANALYZE, BUFFERS)` of the hybrid query (test data: 283 products total, 107 with embeddings, 242 orgs, at most 3 with embeddings per org) uses `Bitmap Index Scan using pk_products` + `Bitmap Heap Scan` + sort and runs in **0.102 ms**; no vector index is used.
- Adding HNSW to the nullable `description_embedding` column would add write/storage cost (roughly 8 KB per embedded product) without helping this query. Skip it for now; revisit if a company's catalogue grows large or the vector branch is split into a separate pure-semantic query path.

### Storage estimate per 1,000 passages

- One `vector(1024)` value takes `4 * 1024 + 8 = 4,104` bytes in pgvector.
- Measured on local PG 18.6/pgvector 0.8.6 with a temporary table of 1,000 passages (`vector(1024)` dense random vectors, 148-character sample content, primary key and HNSW index):
  - heap 216 KB, primary-key index 56 KB, TOAST + its index about 5,472 KB, HNSW index 8,008 KB;
  - total **about 14.1 MB per 1,000 passages** (~14.1 KB per passage), or **about 5.9 MB per 1,000 passages without the HNSW index** (~5.9 KB per passage).
  - The HNSW index stores a copy of each vector plus graph links; at 1,024 dimensions a vector is about 4 KB, and local pages end up holding roughly one element per 8 KB page, hence about 8 KB per passage in the index. Real `@cf/baai/bge-m3` vectors are dense, so expect a similar order of magnitude. The test embedder's sparse hash vectors compress much better (the 1,167-row test table showed 1,088 KB HNSW), so do not use that to size production.
  - Rough capacity: 1 GB of storage fits about **73,000 passages with HNSW** (~170,000 without HNSW), ignoring other tables and Postgres overhead. Longer rule text up to the 1,000-character limit adds at most about 1 KB per passage, small against the vector and index. Check current Neon plan storage limits/pricing before sizing.

### Workers AI cost per 1,000 passages

Official pricing fetched 2026-12-21: Workers AI is billed in **Neurons at $0.011 per 1,000 Neurons** on paid plans, with a **10,000-Neuron daily free allocation** (the Free plan cannot exceed it; Workers Paid is required above it). `@cf/baai/bge-m3` is listed at **$0.012 per million input tokens** and **1,075 Neurons per million input tokens** (the model page rounds it to $0.0118 per million). Inputs are tokenized per passage; approximate tokens as characters / 4 for English planning, then verify with real usage in the Cloudflare dashboard.

| Assumed tokens per passage | 1,000 passages = input tokens | Cost at $0.012 / M tokens | Neurons | Passages/day within 10,000 free Neurons |
| -------------------------- | ----------------------------- | ------------------------- | ------- | --------------------------------------- |
| 25                         | 25,000                        | $0.000300 (0.030 cents)   | 26.9    | about 372,000                           |
| 100                        | 100,000                       | $0.001200 (0.120 cents)   | 107.5   | about 93,000                            |
| 250                        | 250,000                       | $0.003000 (0.300 cents)   | 268.8   | about 37,000                            |
| 500                        | 500,000                       | $0.006000 (0.600 cents)   | 537.5   | about 18,600                            |
| 1,000                      | 1,000,000                     | $0.012000 (1.200 cents)   | 1,075   | about 9,300                             |

- The 18 sample policy rules average 81 characters / 14 words, roughly 20-25 tokens each, so seeding the demo is far below one cent (about $0.0003 per 1,000 passages at 25 tokens). A 10,000-Neuron daily free allocation equals roughly 9.3 million input tokens/day. Query embeddings (one short question per search) are negligible beside seeding.
- Caveats: token counts are estimates (the real tokenizer may differ), the pricing and free allocation above are as published on 2026-12-21 and can change, and real `bge-m3` usage has not been measured here because no Workers AI token/account ID or Neon `step-08` branch is available in this session. Check the Cloudflare dashboard after the measured `npm run embed` for actual Neurons.

### Deployment commands (completed 2026-12-21; threshold redeploy 2026-12-22)

**Current status: DEPLOYED.** `learn-mcp-step-08` is live at `https://learn-mcp-step-08.noorulhuda682.workers.dev/mcp`. The Neon `step-08` branch (`br-twilight-mud-bivym52s`), both step-08 Hyperdrive configs (query caching disabled), remote D1 auth migrations, production secrets and Workers AI credentials were set up, the demo policies were seeded, and the Worker was deployed. The commands below are kept as the runbook for a fresh environment. Run them from `step-08-semantic-search-pgvector/`:

```sh
# 0. Confirm CLIs are logged in.
npx wrangler whoami
neon me

# 1. Create the Neon branch step-08 from step-07 (or create it in the Neon Console),
#    and read its direct (non-pooled) owner connection string.
neon branches create --project-id "$NEON_PROJECT_ID" --name step-08 --parent step-07
export NEON_STEP_08_DATABASE_URL="$(neon connection-string step-08 --project-id "$NEON_PROJECT_ID")"
# If you have a dedicated enterprise database, export its direct owner URL too:
# export NEON_STEP_08_ENTERPRISE_DATABASE_URL="postgresql://..."

# 2. Apply all Postgres migrations (0001..0006, including 0005 pgvector tables and
#    0006 HNSW index) to the shared database and every enterprise database.
DATABASE_URL="$NEON_STEP_08_DATABASE_URL" \
TENANT_DATABASE_URLS="$NEON_STEP_08_ENTERPRISE_DATABASE_URL" \
npm run migrate

# 3. Create fresh step-08 Hyperdrive configs with query caching DISABLED.
npx wrangler hyperdrive create learn-mcp-step-08 \
  --connection-string "$NEON_STEP_08_DATABASE_URL" --caching-disabled
npx wrangler hyperdrive create learn-mcp-step-08-enterprise \
  --connection-string "$NEON_STEP_08_ENTERPRISE_DATABASE_URL" --caching-disabled
# Replace the two placeholder ids in wrangler.jsonc with the returned ids,
# then regenerate types/check: npm run typecheck

# 4. Apply D1 auth migrations locally and remotely.
npx wrangler d1 migrations apply learn-mcp-step-08-auth --local
npx wrangler d1 migrations apply learn-mcp-step-08-auth --remote

# 5. Set fresh production secrets (prompted; never write them into files or chat).
npx wrangler secret put BETTER_AUTH_SECRET   # generate a fresh 32+ character secret
npx wrangler secret put BETTER_AUTH_URL      # https://learn-mcp-step-08.noorulhuda682.workers.dev
# Optional override only if eval picks a different threshold than the 0.6 default:
# npx wrangler secret put SEARCH_SIMILARITY_THRESHOLD

# 6. Put WORKERS_AI_API_TOKEN, WORKERS_AI_ACCOUNT_ID and (optionally)
#    EMBED_ORG_IDS=<acme-org-id>,<globex-org-id> in git-ignored .env.workers-ai.
#    DATABASE_URL here is only for these one-off scripts; the Worker uses Hyperdrive.
DATABASE_URL="$NEON_STEP_08_DATABASE_URL" npm run embed -- --dry-run
DATABASE_URL="$NEON_STEP_08_DATABASE_URL" npm run embed
DATABASE_URL="$NEON_STEP_08_DATABASE_URL" npm run eval:retrieval
DATABASE_URL="$NEON_STEP_08_DATABASE_URL" npm run eval:hybrid

# 7. Only when explicitly asked to deploy (publishes a public URL):
npm run typecheck
npx vitest run
npm run deploy
```

- Real `embed`/`eval:retrieval` runs are done: threshold tuned to **0.6**, `DEFAULT_SIMILARITY_THRESHOLD` and `evals/retrieval.json` updated, Worker redeployed. `npm run eval:hybrid` measured 3/3 vector-only and 3/3 hybrid with the real embedder.
- Deploy is done, OAuth sign-in as both companies is done, the live `/mcp` URL is at the top of this file, and the cited-answer and abstention checks passed in Claude and ChatGPT. Screenshots `claude.png` and `chatgpt.png` still need to be saved in this folder. Never commit `.env.workers-ai`, `.dev.vars` or connection strings.

### Claude and ChatGPT prompt checklist (after deploy and seeding)

Connect each client to the deployed `/mcp` URL and sign in with a company user: one user in **Acme Distributors** and one in **Globex Retail** (set `EMBED_ORG_IDS` to those companies' real org IDs before `npm run embed`, and have real products with descriptions seeded). Claude and ChatGPT each pick the company at connection time; there is no switch-company tool, so use separate connections/chats for the two companies. Do these checks in both **Claude (claude.ai/Claude Desktop)** and **ChatGPT (custom MCP server / Plugins)**:

1. **Cited policy answer (each company):** ask in your own words, for example _"Can you check our sales policies: what is the standard discount for a new customer, and where is that rule written?"_
   - Expect `search_sales_policy` with `abstained: false` and a match citing `Discount policy (discounts.md) line 1`.
   - Acme answers **10%**; Globex answers **15%**. The answer must include the document title, `discounts.md`, and line number.
2. **Abstention (each company):** ask _"What is our policy on employee annual leave?"_ (or an off-topic password question).
   - Expect `search_sales_policy` with `abstained: true`, `matches: []`, and an answer saying the company's policies do not cover it, with no invented rule. If the real model does not abstain, tune `SEARCH_SIMILARITY_THRESHOLD` against the real eval before accepting.
3. **Product search by meaning:** ask _"Find a product that keeps vaccines cold during delivery."_
   - Expect `find_products` to return **Vaccine Cooler** (`vaccine-cooler`) with its catalogue description, citation and stored unit price; no invented product or price. If the demo catalogue has a product code, also try the exact code (it should return `wordMatch: true` beside meaning matches).
4. **Same question, two companies, each gets its own rule:** connect as Acme and ask _"Can I give a new customer a 15% discount, and who has to approve it?"_ Then connect as Globex and ask the same question.
   - Acme: standard limit is **10%** (`discounts.md` line 1); a 15% discount is above that and needs written finance-director approval (`discounts.md` line 3).
   - Globex: standard limit is **15%** (`discounts.md` line 1); any discount above 15% needs written finance-director approval (`discounts.md` line 3).
   - Neither answer should mention the other company's numbers or cite the other company's document.

Save a screenshot showing a cited policy answer and an abstention in Claude as `claude.png` and in ChatGPT as `chatgpt.png` in this step folder, then update the live URL at the top of `NOTES.md`.

### Client test results (2026-12-22)

- **Claude:** a policy question returned a cited answer from the company's own `discounts.md` passage (document, title and line), and an off-topic question abstained with the "policies do not cover this" message. Working.
- **ChatGPT (custom MCP server):** the same cited-answer and abstention checks passed. Working.
- The live companies each added their `discounts.md` document through the admin-only `add_policy_document` tool, and the replies cited only their own company's passage.
- Not yet tested live: `find_products` semantic search (the live companies' products have no description embeddings yet; see the known gap at the top) and the same-question-two-companies check.
- **Screenshots still to save:** `claude.png` and `chatgpt.png` are not in this folder yet.

### Stage 8 verification

- `npm run typecheck`: passed.
- `npx vitest run`: **21 test files, 127 tests passed** (after the query change and HNSW migration).
- `EMBEDDING_PROVIDER=test npm run eval:retrieval`: **10/10 found in top three, 2/2 correct abstentions**, threshold 0.3, exit 0.
- Real `@cf/baai/bge-m3 npm run eval:retrieval` on the Neon `step-08` branch: **10/10 found in top three, 2/2 correct abstentions**, threshold **0.6**, exit 0 (after updating the threshold from 0.35).
- Real `npm run eval:hybrid`: vector-only **3/3**, hybrid **3/3**.
- Fresh temporary local Postgres database migrated with all five migrations (`0001`, `0003`, `0004`, `0005`, `0006`), and `idx_policy_passages_embedding_hnsw` present; temporary database dropped.
- Deployed `learn-mcp-step-08` on 2026-12-21, redeployed 2026-12-22 with the 0.6 threshold (version `050b0793-80f0-474e-bbf5-b3ae8649cbe6`); `/mcp` responds behind OAuth as expected.
- No git commit or git push was run; `README.md` in this step was not edited.

## Status

Step 08 is built, deployed and tested: pgvector migration (`0005`) and HNSW index (`0006`), AI binding + `bge-m3` embedder + deterministic test embedder, per-tenant seeding, read-only `search_sales_policy` (cited passages or abstain) and `find_products` (hybrid meaning + words), admin-only `add_policy_document` with atomic replacement, the 12-question retrieval eval with CI gate, real-model threshold tuned to **0.6**, hybrid SKU benchmark, EXPLAIN/cost analysis, live Worker at `https://learn-mcp-step-08.noorulhuda682.workers.dev/mcp`, and cited-answer + abstention checks passing in both Claude and ChatGPT. Final gate: `npm run typecheck` and `npx vitest run` passed (**21 test files, 127 tests**); real-model eval 10/10 + 2/2 at threshold 0.6; test-embedder eval 10/10 + 2/2 at threshold 0.3.

Remaining to finish submission (all manual, learner-owned): save `claude.png` and `chatgpt.png` in this folder; add the project defence video link; write the practice-question answers line; rewrite the reflection draft below in your own words; optionally run `npm run embed` with the real company IDs to seed product descriptions for the live `find_products` check; then review, commit, tag `step-08-done` and push in GitHub Desktop. Never commit `.env.workers-ai`, `.dev.vars` or connection strings.

## Reflection (draft — rewrite in your own words)

- **What I learned:** how search by meaning works end to end — splitting policy documents into numbered passages, embedding them with `bge-m3` under the same row-level security as business data, and returning a cited passage or an honest abstention instead of a guess.
- **What was hard and how I got past it:** tuning the similarity threshold. The test embedder's 0.3 did not fit the real model — off-topic questions scored around 0.5, so I measured the real eval, raised the threshold to 0.6, and redeployed so abstention really works.
- **What I will learn next on my own:** how to tune retrieval as documents grow (more questions, better passages, when an HNSW index starts to matter), and how to connect that measurement to the next step's generative UI.
