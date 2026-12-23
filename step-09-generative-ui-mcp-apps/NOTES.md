Planned /mcp URL: https://learn-mcp-step-09.noorulhuda682.workers.dev/mcp

# Step 09 notes: Generative UI with MCP Apps

## Status

Copied from `step-08-semantic-search-pgvector/` on 2026-12-23 (UTC). The step-09 widget implementation has not started yet; `build:widgets` is a placeholder script and there is no widget source yet.

## Verification at copy time

- `npm install`: passed, 0 vulnerabilities.
- `npm run typecheck`: passed.
- `npm test`: **21 test files, 127 tests passed**.
- Local Postgres test database `learn_mcp_step_09_test` created and migrated with `0001_business_schema`, `0003_rls_policies`, `0004_company_settings`, `0005_semantic_search` and `0006_semantic_search_hnsw`.

## Manual Cloudflare and Neon setup still required

- Create KV namespace `learn-mcp-step-09-notes` and replace the placeholder id in `wrangler.jsonc`.
- Create D1 database `learn-mcp-step-09-auth`, replace the placeholder `database_id`, and apply `migrations/` locally and remotely.
- Create Neon branch `step-09` from `step-08`, run `npm run migrate` against it (and any enterprise database), and create fresh caching-disabled Hyperdrive configs `learn-mcp-step-09` and `learn-mcp-step-09-enterprise`; replace both placeholder ids in `wrangler.jsonc`.
- Add `.env.workers-ai` with `WORKERS_AI_API_TOKEN` and `WORKERS_AI_ACCOUNT_ID` for real embedding runs.
- Set `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` as Worker secrets before deploying. Do not deploy until explicitly asked.
