Planned /mcp URL: https://learn-mcp-step-09.noorulhuda682.workers.dev/mcp

# Step 09 notes: Generative UI with MCP Apps

## Status

Copied from `step-08-semantic-search-pgvector/` on 2026-12-23 (UTC).

Stage 2 complete: React widget build pipeline (Vite + `vite-plugin-singlefile`) and the `ui://` resource registration helper are in place, with a minimal smoke-test widget. The full SalesChart/OrderForm widgets, tool-to-widget linkage and widget messaging are still to build in later stages.

## Stage 2 decisions

- Added runtime deps `@modelcontextprotocol/ext-apps@2.2.0`, `react@19.3.1`, `react-dom@19.3.1`; dev deps `vite@8.4.5`, `@vitejs/plugin-react@6.4.0`, `vite-plugin-singlefile@2.3.4`, `@types/react@19.3.4`, `@types/react-dom@19.3.0`. Peer check passed against `@modelcontextprotocol/server@2.4.0`, `@modelcontextprotocol/client@2.4.0`, `@modelcontextprotocol/core@2.4.0`, `zod@4.6.7` and React 19.
- Widget code uses only standard `@modelcontextprotocol/ext-apps` v2 APIs and React hooks; no client-specific APIs (`window.openai`).
- Widget sources live in `widgets/`:
  - `shared/theme.ts`: host safe-area insets → `--mcp-safe-area-*` CSS variables, with initial context and `hostcontextchanged` updates.
  - `shared/base.css`: host CSS token fallbacks, transparent background and safe-area padding.
  - `smoke-test.html` + `smoke-test/main.tsx`: minimal React widget using `useApp`, `useHostStyles` and `useSafeAreaInsets`.
- `vite.config.ts` + `scripts/build-widgets.ts` build each `widgets/<name>.html` in its own Vite run into `dist/widgets/<name>.html`. One run per widget because `vite-plugin-singlefile` inlines one HTML entry; the script cleans `dist/widgets` first and fails on non-HTML sidecar files. Current output: `dist/widgets/smoke-test.html` (~462 KB, inline JS/CSS, no external assets).
- `package.json`: `build:widgets` builds the bundles; `deploy` runs `npm run build:widgets` before `wrangler deploy`; `predev`/`pretest` build widgets; `typecheck` runs root `tsc` and `tsc -p widgets/tsconfig.json`.
- `src/ui/resources.ts` registers bundled HTML with standard `registerAppResource` and `RESOURCE_MIME_TYPE` (`text/html;profile=mcp-app`), plus strict deny-by-default CSP (`connectDomains`, `resourceDomains`, `frameDomains`, `baseUriDomains` all `[]`) in both listing metadata and read content. `src/server.ts` calls `registerUiResources(server)`.
- Worker imports built HTML as a text module from `dist/widgets/`; Wrangler and `@cloudflare/vitest-plugin` have a default `**/*.html` Text rule, so no custom `rules` entry is needed (`src/types/html.d.ts` declares the import for TypeScript).
- `test/ui-resources.test.ts` (3 tests) checks the self-contained smoke-test bundle and the `ui://` listing/read MIME type, HTML content and CSP metadata.

## Verification

Run from `step-09-generative-ui-mcp-apps/` on 2026-12-23 (UTC):

- `npm run build:widgets`: passed (`Built dist/widgets/smoke-test.html`).
- `npm run typecheck`: passed (`wrangler types`, `tsc`, `tsc -p widgets/tsconfig.json`).
- `npm test`: **22 test files, 130 tests passed** (127 previous + 3 new).
- Earlier copy/setup verification: `npm install` passed with 0 vulnerabilities; local Postgres test database `learn_mcp_step_09_test` created and migrated with `0001_business_schema`, `0003_rls_policies`, `0004_company_settings`, `0005_semantic_search` and `0006_semantic_search_hnsw`.

## Manual Cloudflare and Neon setup still required

- Create KV namespace `learn-mcp-step-09-notes` and replace the placeholder id in `wrangler.jsonc`.
- Create D1 database `learn-mcp-step-09-auth`, replace the placeholder `database_id`, and apply `migrations/` locally and remotely.
- Create Neon branch `step-09` from `step-08`, run `npm run migrate` against it (and any enterprise database), and create fresh caching-disabled Hyperdrive configs `learn-mcp-step-09` and `learn-mcp-step-09-enterprise`; replace both placeholder ids in `wrangler.jsonc`.
- Add `.env.workers-ai` with `WORKERS_AI_API_TOKEN` and `WORKERS_AI_ACCOUNT_ID` for real embedding runs.
- Set `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` as Worker secrets before deploying. Do not deploy until explicitly asked.
