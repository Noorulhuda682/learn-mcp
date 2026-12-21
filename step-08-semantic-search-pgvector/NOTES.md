Live /mcp URL: (pending deploy — expected https://learn-mcp-step-08.noorulhuda682.workers.dev/mcp)

# Step 08 notes: Search by Meaning with pgvector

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

## Status

Stage 4 complete (AI binding, embedding module, test embedder, seed policies/product descriptions, `npm run embed`, tests and docs). Stage 4 gate passed: `npm run typecheck` and `npx vitest run` (**18 test files, 114 tests**). Next: Stage 5 (search tools). Remote `npm run migrate` and the real measured `npm run embed` against the Neon `step-08` branch and enterprise DB still wait on the branch, Hyperdrive IDs, and a Workers AI token/account ID. No git commit or push was run.
