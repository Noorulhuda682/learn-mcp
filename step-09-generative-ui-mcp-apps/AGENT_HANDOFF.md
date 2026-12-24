# Agent Handoff — Step 09 (Stages 1–5 complete)

Date: 2026-12-23 (UTC)
Working directory: `step-09-generative-ui-mcp-apps/`

## Current state

- Copied `step-08-semantic-search-pgvector/` into `step-09-generative-ui-mcp-apps/` following `AGENTS.md`, "Copying a step" (103 source/config files). Left `step-08-semantic-search-pgvector/`, `AGENTS.md`, root `README.md` and `step-09-generative-ui-mcp-apps/README.md` untouched.
- **Stage 2 complete:** React widget build pipeline (Vite + `vite-plugin-singlefile`), shared theme/safe-area helpers, smoke-test widget and `ui://` resource registration helper.
- **Stage 3 complete:** OrdersTable React widget and `list_orders` tool linked through standard MCP Apps metadata, with tenant-scoped queries, concise text + structured output, and tests for tenant isolation, pagination, widget states/XSS escaping, bundle self-containment and resource linkage.
- **Stage 4 complete:** SalesChart React widget linked to `get_sales_summary` and OrderForm React widget linked to `create_order`, with live membership/role re-checks, tenant isolation, XSS/state tests and bundle checks.
- **Stage 5 complete:** intent-routing descriptions sharpened across the three tools and widget metadata, offline portability/bundle checks added (`npm run check:widgets`, wired into `pretest`), a 12-prompt intent-routing fixture/test added, retrieval/hybrid eval scripts confirmed offline, and a Claude (web + Desktop) / ChatGPT manual test checklist prepared in `NOTES.md`.
- Still to do in Stage 6: deploy and run the dual-client manual checklist in Claude (web and Desktop) and ChatGPT, recording anything that differs between clients.
- No git commit, tag or push was run. No deploy was run and no Cloudflare/Neon resources were created.

## Stage 5 decisions (2026-12-23 UTC)

### Intent-routing descriptions

- `src/tools/list-orders.ts`: description now leads with "individual orders as a table" plus filters and cursor pagination, names `OrdersTable`, tells the model to choose it for listing/browsing/filtering orders, and explicitly redirects aggregated totals/trends to `get_sales_summary` and new orders to `create_order`.
- `src/tools/get-sales-summary.ts`: description now leads with "aggregated revenue totals grouped by month, product or customer", names `SalesChart`, gives example intents (sales by month, monthly revenue, top products), and redirects individual orders/history to `list_orders` and order entry to `create_order`.
- `src/tools/create-order.ts`: description now leads with opening `OrderForm` to enter/place a new order, explains the form submits back via `create_order`, redirects browsing to `list_orders` and analysis to `get_sales_summary`, and preserves the admin-only live role/membership re-check plus 403/no-write semantics and atomic write details.
- `src/ui/resources.ts`: app metadata descriptions for `WIDGETS.ordersTable`, `salesChart` and `orderForm` now name their linked tool and describe the view/actions. MIME, `DENY_ALL_CSP` and all handler/schema/tenant/auth logic are unchanged.
- `src/tools/list-orders.ts`, `get-sales-summary.ts` and `create-order.ts` handlers are untouched; Stage 4 tests still pass unchanged.

### Offline widget/payload/portability checks

- New `scripts/check-widgets.ts` (`npm run check:widgets`, run automatically in `pretest` after `build:widgets`; no network or secrets):
  - Scans all 21 source files under `widgets/` and `src/ui/` for client-specific host globals (`window.openai`, `globalThis.openai`, `self.openai`, bracket access), `dangerouslySetInnerHTML`, inner/outerHTML assignment, `insertAdjacentHTML`, `document.write`, and `eval`/`new Function`.
  - Verifies every `widgets/<name>.html` entry has a matching `dist/widgets/<name>.html` bundle and no stray sidecar files.
  - Enforces per-bundle size bounds 100 KiB–512 KiB and total built payload ≤ 2.5 MiB; requires an inline module script and inline style; rejects external script `src`, stylesheet `link`, CSS `@import`, CSS `url(http…)` and JS `import`/`from` URLs, and `window.openai` in built HTML.
  - Current bundles: `order-form.html` 479,473 bytes, `orders-table.html` 469,047, `sales-chart.html` 469,708, `smoke-test.html` 462,602; total 1,880,830 bytes.
- Implemented as a Node script (not a Vitest test) because Vitest runs inside the Workers runtime without filesystem access; `pretest` makes `npm test` fail if the source or bundle checks fail.

### Intent-routing fixture and tests

- New `test/intent-routing-fixture.ts`: 12 sample prompts (4 each for `list_orders`, `get_sales_summary`, `create_order`) with expected tool, widget, arguments and contrast; the same prompts are documented in `NOTES.md`.
- New `test/intent-routing.test.ts` (2 tests):
  - Verifies each of the three tools links to its expected `ui://` widget, names its intended use and the other two tools, keeps expected read-only/write annotations, exposes no `org_id`/`userId`/company-like input fields, and that the resource metadata descriptions/MIME/CSP match.
  - Validates the fixture covers 12 unique prompts (4 per tool), matches each tool's linked widget, and that expected argument keys/enums exist in the live MCP `inputSchema` from `tools/list`.
- Retrieval/hybrid eval scripts unchanged and confirmed compatible with step-09's offline runner using the local test DB:
  - `EMBEDDING_PROVIDER=test DATABASE_URL=postgresql://connector_no_bypassrls:test_password@127.0.0.1:5432/learn_mcp_step_09_test npm run eval:retrieval` → 10/10 found in top three, 2/2 correct abstentions (meets baseline).
  - Same env `npm run eval:hybrid` → vector-only 0/3, hybrid 3/3; keeps full-text word-match path. No network or secrets used.

### Stage 5 verification

Run from `step-09-generative-ui-mcp-apps/` on 2026-12-23 (UTC):

```sh
npm run build:widgets && npm run typecheck && npm test
```

- `npm run build:widgets`: passed — 4 self-contained widget bundles.
- `npm run check:widgets` (also run inside `npm test` via `pretest`): passed.
- `npm run typecheck`: passed — `wrangler types`, root `tsc`, widget `tsc`.
- `npm test`: **26 test files, 155 tests passed** (153 after Stage 4 + 2 intent-routing tests).
- Eval confirmation above passed offline.
- No deploy, commit, tag or push was run.

## Stage 4 decisions (2026-12-23 UTC)

### SalesChart widget and `get_sales_summary`

- `widgets/sales-chart.html` + `widgets/sales-chart/` (`data.ts`, `SalesChartView.tsx`, `main.tsx`, `sales-chart.css`):
  - `main.tsx` uses only standard `@modelcontextprotocol/ext-apps/react` `useApp` (with `onAppCreated` registering `toolresult`/`toolcancelled` before connect), `useHostStyles` and the shared `useSafeAreaInsets`; no `window.openai` or client-specific APIs.
  - `data.ts` defensively parses `{ summary: [{ key, total }], group }` from `structuredContent` and turns MCP error results into `error` messages; accepts only decimal strings for totals.
  - `SalesChartView.tsx` renders loading, empty, error and populated states: an accessible inline SVG bar chart (`role="img"`, title/desc, bar `<title>` tooltips) plus a breakdown table. All untrusted keys, totals and error text render only as React text children (no `innerHTML`/`dangerouslySetInnerHTML`).
  - CSS uses host variables with light/dark fallbacks, horizontal scroll and safe-area padding via the shared `.widget-shell`.
- Rewrote `src/tools/get-sales-summary.ts`:
  - Registered with standard `registerAppTool` and `_meta.ui.resourceUri = SALES_CHART_URI` (`ui://widgets/sales-chart.html`).
  - Zod 4 `z.object` input/output schemas passed directly, `annotations: { readOnlyHint: true, openWorldHint: false }`; description guides the model to use it for totals/trends/breakdowns and `list_orders` for individual orders.
  - Fixed the month query alias to `AS key` and made every total `COALESCE(SUM(...)::text, '0')`; kept `summary` totals as decimal strings.
  - Queries run inside `db.withTenant()` with explicit `org_id = current_setting('app.tenant_id', true)` filters plus RLS; company comes only from the verified tenant.
  - Returns the existing concise text summary/empty message plus `structuredContent: { summary, group }`.

### OrderForm widget and `create_order`

- `widgets/order-form.html` + `widgets/order-form/` (`data.ts`, `OrderFormView.tsx`, `main.tsx`, `order-form.css`):
  - `main.tsx` uses standard `useApp`, `useHostStyles` and shared `useSafeAreaInsets`; listens for `toolinput` (prefill from model arguments), `toolresult` and `toolcancelled`, and calls `create_order` back through the standard `app.callServerTool()` API.
  - `data.ts` keeps parsing, form validation, prefilling and submit logic DOM-free: validates customer/product IDs, 1–10 unique items, integer quantities ≥ 1 and optional real `YYYY-MM-DD` dates; builds only `create_order` arguments (never org/user fields); turns host/tool errors and malformed `structuredContent` into recoverable error messages.
  - `OrderFormView.tsx` renders loading, idle form, submitting, error and success states; all untrusted values/messages render only as React text.
  - CSS uses host variables with light/dark fallbacks and safe-area padding.
- Rewrote `src/tools/create-order.ts`:
  - Registered with standard `registerAppTool` and `_meta.ui.resourceUri = ORDER_FORM_URI` (`ui://widgets/order-form.html`); `annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false }`.
  - Zod 4 `z.object` schemas with trimmed/max-50 IDs, 1–10 product IDs, matching quantities array, integer quantities ≥ 1, unique product IDs and optional ISO `orderDate`; `@modelcontextprotocol/server`'s `ServerNotifier` typing for `notify`.
  - **Live authority re-check:** accepts `env: CreateOrderToolEnv` (`AUTH_DB?: D1Database`) wired from `createServer`'s env, and calls `currentRole(env.AUTH_DB, tenant.userId, tenant.orgId)` right before the write. Missing membership returns `403 Forbidden` (removed), demoted/non-admin roles return `403 Forbidden` (admins only), and missing auth DB returns a recoverable tool error. No write happens when refused.
  - Customer/product lookups and inserts remain inside one `db.withTenant()` transaction with explicit `current_setting('app.tenant_id', true)` checks, preserved error strings, `unitPrice` strings and `notify.resourcesChanged()` after commit.

### Resources and tests

- `src/ui/resources.ts`: added `SALES_CHART_URI` and `ORDER_FORM_URI` exports and `WIDGETS.salesChart` / `WIDGETS.orderForm` entries serving `RESOURCE_MIME_TYPE` and strict `DENY_ALL_CSP`; `src/server.ts` passes `env` to `registerCreateOrder`.
- `src/tools/list-orders.ts`: description tweaked to contrast with `get_sales_summary`.
- `test/sales-chart.test.ts` (5 tests): `get_sales_summary`→SalesChart linkage/annotations; resource list/read MIME + CSP + exact HTML; cross-tenant isolation for month/product/customer summaries and empty state; defensive parsing/error classification; loading/empty/error/populated rendering and XSS escaping.
- `test/order-form.test.ts` (8 tests): `create_order`→OrderForm linkage/annotations; resource list/read MIME + CSP + exact HTML; cross-tenant order creation/refusal with no leaks; live role/membership re-checks (plain member refused, demoted admin refused with no order, removed member gets HTTP 403); `callServerTool` argument tests, tool/malformed/transport error handling and form validation; loading/idle/submitting/error/success rendering and XSS escaping.
- `test/ui-resources.test.ts`: added self-contained bundle checks for `sales-chart.html` and `order-form.html` (inline JS/CSS, no external assets, no `window.openai`).

### Stage 4 verification

Run from `step-09-generative-ui-mcp-apps/` on 2026-12-23 (UTC):

```sh
npm run build:widgets && npm run typecheck && npm test
```

- `npm run build:widgets`: passed — `dist/widgets/order-form.html` (~468 KB), `orders-table.html` (~458 KB), `sales-chart.html` (~459 KB), `smoke-test.html` (~452 KB), all self-contained.
- `npm run typecheck`: passed — `wrangler types`, root `tsc` and widget `tsc`.
- `npm test`: **25 test files, 153 tests passed** (138 after Stage 3 + 5 SalesChart + 8 OrderForm + 2 bundle checks added; note OrdersTable bundle test remains one test).

## Stage 3 decisions (2026-12-23 UTC)

### OrdersTable widget

- Widget sources under `widgets/orders-table/`:
  - `widgets/orders-table.html`: entry HTML (title `Stockroom orders`), builds to `dist/widgets/orders-table.html` (~469 KB single file, inline JS/CSS).
  - `widgets/orders-table/main.tsx`: uses only standard `@modelcontextprotocol/ext-apps/react` APIs — `useApp` with an `onAppCreated` handler registering `toolresult` and `toolcancelled` before connect, `useHostStyles(app, app?.getHostContext())`, and shared `useSafeAreaInsets(app)`. No `window.openai` or client-specific APIs.
  - `widgets/orders-table/data.ts`: parses `structuredContent` (and MCP error results) into `loading | error | ready` view state; validates order fields and arrays; no DOM/React dependency.
  - `widgets/orders-table/OrdersTableView.tsx`: presentational React view handling loading, empty, error and populated states with accessible table markup. All untrusted customer/order fields render only as React text children; no `innerHTML` or `dangerouslySetInnerHTML`.
  - `widgets/orders-table/orders-table.css`: uses host CSS variables with light/dark fallbacks, horizontal scroll for narrow viewports, and the shared `.widget-shell` safe-area padding.
- `widgets/tsconfig.json` / root `tsconfig.json`: root `tsconfig.json` now sets `"jsx": "react-jsx"` so root tests can import the presentational `.tsx` view for escaped-output checks; Worker build remains Wrangler/esbuild and `tsc` remains type-check only.

### `list_orders` tool (rewritten and linked)

- `src/tools/list-orders.ts`:
  - Registered with standard `registerAppTool` from `@modelcontextprotocol/ext-apps/server` and `_meta: { ui: { resourceUri: ORDERS_TABLE_URI } }` (helper also adds the legacy `ui/resourceUri` key for older hosts). `ORDERS_TABLE_URI` is exported from `src/ui/resources.ts`.
  - Input and output schemas are now `z.object(...)` values passed directly (not `.shape`), with tighter validation: ISO `YYYY-MM-DD` date filters, trimmed/max-50 customer/product IDs, cursor max 512, limit 1–50 default 20.
  - `annotations: { readOnlyHint: true, openWorldHint: false }`; title and description explain it renders the OrdersTable widget and works text-only too.
  - Tenant comes only from the verified `Tenant` passed by `createServer`; no org/user inputs. Queries run inside `db.withTenant()` and explicitly filter `o.org_id = current_setting('app.tenant_id', true)` in addition to RLS.
  - Uses real schema columns from `postgres/migrations/0001_business_schema.sql` and relationship `org_id` joins. Product filter uses `EXISTS` so an order's total/product list stays complete; product IDs/names come from ordered `ARRAY_AGG` arrays.
  - Fixed cursor pagination: opaque base64 `v1:<offset>` cursor, fetches `limit + 1` to compute `hasMore`, returns `nextCursor` only when more pages exist, and returns a recoverable `toolError` for malformed cursors. Removed the old placeholder cursor/count behavior.
  - Always returns a concise text summary (order lines, plus cursor when more pages exist) and matching `structuredContent` (`orders`, `count` = page size, `nextCursor?`, `hasMore`). Empty responses use clear messages for no orders, no filtered matches, or past the last page.
- `src/ui/resources.ts`: added `ordersTable` to `WIDGETS` with `ui://widgets/orders-table.html`, description and imported built HTML; uses existing `DENY_ALL_CSP` for listing and read metadata and `RESOURCE_MIME_TYPE` (`text/html;profile=mcp-app`).

### Tests added/updated

- `test/orders-table.test.ts` (7 tests):
  - Verifies `tools/list` links `list_orders` to `ui://widgets/orders-table.html` via `_meta.ui.resourceUri`, with read-only annotations.
  - Verifies the linked resource is listed and readable with MCP Apps MIME type, deny-all CSP and exact bundled HTML.
  - Creates orders as two separate signed-in companies and proves each `list_orders` call returns only its own orders (structuredContent + text), and cross-company customer filtering returns empty with no leaked IDs/names.
  - Creates three orders and verifies cursor pagination pages (newest first, `hasMore`, `nextCursor`, next page) and recoverable invalid-cursor error.
  - Renders the presentational widget with `react-dom/server` `renderToStaticMarkup` to verify loading/empty/error/populated states.
  - Verifies untrusted customer/product strings such as `<img ...>` and `<script>` are HTML-escaped as text, not rendered as markup.
  - Verifies `classifyToolResult` / `parseOrdersData` handling of success, tool error and malformed structured data.
- `test/ui-resources.test.ts`: added a self-contained bundle check for `dist/widgets/orders-table.html` alongside the existing smoke-test/resource tests.

## Stage 2 summary (completed)

- Dependencies installed: runtime `@modelcontextprotocol/ext-apps@2.2.0`, `react@19.3.1`, `react-dom@19.3.1`; dev `vite@8.4.5`, `@vitejs/plugin-react@6.4.0`, `vite-plugin-singlefile@2.3.4`, `@types/react@19.3.4`, `@types/react-dom@19.3.0`. Peer compatibility confirmed with `@modelcontextprotocol/server`/`client`/`core` 2.4.0, `zod` 4.6.7 and Vite 8.4.5; `npm install` reported 0 vulnerabilities.
- `vite.config.ts` + `scripts/build-widgets.ts`: build each `widgets/<name>.html` in its own Vite run with `vite-plugin-singlefile` into `dist/widgets/`, clean the output folder first and fail on non-HTML sidecars.
- `package.json` scripts: `build:widgets` runs the build script; `deploy` runs `build:widgets` before `wrangler deploy`; `predev`/`pretest` build widgets; `typecheck` runs Wrangler types, root `tsc` and widget `tsc`.
- Shared widget helpers: `widgets/shared/theme.ts` (`applySafeAreaInsets`, `useSafeAreaInsets` using standard `hostcontextchanged` partial updates) and `widgets/shared/base.css` (transparent background, host token fallbacks, safe-area padding).
- Built HTML is imported as a text module from `dist/widgets/`; Wrangler and `@cloudflare/vitest-plugin` default `**/*.html` Text rules handle it (`src/types/html.d.ts` declares `*.html` imports for TypeScript). `wrangler.jsonc` documents this and needs no custom rules entry.

## Copy-stage renames and local setup

- `wrangler.jsonc`: Worker `learn-mcp-step-09`; KV binding `learn_mcp_step_09_notes` / placeholder id `...0009`; D1 `learn-mcp-step-09-auth` / placeholder id `...0009`; Hyperdrive placeholders `...0019` and `...001a`; `compatibility_date` `2026-12-23`.
- `package.json` / lockfile: package `learn-mcp-step-09`; `wrangler` 4.177.0 and `@cloudflare/vitest-plugin` 1.13.2 (workerd 1.20261217.1 supports date through 2026-12-31).
- `src/server.ts` server name `learn-mcp-step-09`, calls `registerUiResources(server)`; step-08 references updated in KV store/settings/tests, test DB `learn_mcp_step_09_test`, `.dev.vars.example`, `scripts/run-migrations.ts`, `TENANCY.md`.
- Fresh git-ignored `.dev.vars` created (mode 600, secret not displayed). Local Postgres test DB `learn_mcp_step_09_test` created and migrated (`0001`, `0003`, `0004`, `0005`, `0006`).

## Resources and manual steps still required before deploy

| Resource | Value | Status |
|---|---|---|
| Worker | `learn-mcp-step-09` | Configured; not deployed |
| KV notes namespace | `00000000000000000000000000000009` | Placeholder; create `learn-mcp-step-09-notes` |
| D1 auth database | `learn-mcp-step-09-auth` / `00000000-0000-0000-0000-000000000009` | Placeholder; create and migrate |
| Hyperdrive shared (`HYPERDRIVE`) | `00000000000000000000000000000019` | Placeholder; create step-09 caching-disabled config |
| Hyperdrive enterprise (`HYPERDRIVE_ENTERPRISE`) | `0000000000000000000000000000001a` | Placeholder; create step-09 caching-disabled config |
| Workers AI binding | `AI` | Configured |
| Local test Postgres | `learn_mcp_step_09_test` | Created and migrated |
| `.dev.vars` | Fresh git-ignored file | Created |

Planned `/mcp` URL: `https://learn-mcp-step-09.noorulhuda682.workers.dev/mcp`

1. Create KV namespace and replace placeholder id:
   ```sh
   npx wrangler kv namespace create learn-mcp-step-09-notes
   ```
2. Create D1 DB, replace placeholder `database_id`, apply migrations:
   ```sh
   npx wrangler d1 create learn-mcp-step-09-auth
   npx wrangler d1 migrations apply learn-mcp-step-09-auth --local
   npx wrangler d1 migrations apply learn-mcp-step-09-auth --remote
   ```
3. Create Neon branch `step-09` from `step-08` and run Postgres migrations:
   ```sh
   neon branches create --project-id "$NEON_PROJECT_ID" --name step-09 --parent step-08
   export NEON_STEP_09_DATABASE_URL="$(neon connection-string step-09 --project-id "$NEON_PROJECT_ID")"
   DATABASE_URL="$NEON_STEP_09_DATABASE_URL" \
   TENANT_DATABASE_URLS="$NEON_STEP_09_ENTERPRISE_DATABASE_URL" \
   npm run migrate
   ```
4. Create fresh step-09 Hyperdrive configs with query caching disabled, replace both placeholder ids, then `npm run typecheck`:
   ```sh
   npx wrangler hyperdrive create learn-mcp-step-09 \
     --connection-string "$NEON_STEP_09_DATABASE_URL" --caching-disabled
   npx wrangler hyperdrive create learn-mcp-step-09-enterprise \
     --connection-string "$NEON_STEP_09_ENTERPRISE_DATABASE_URL" --caching-disabled
   ```
5. Add git-ignored `.env.workers-ai` with `WORKERS_AI_API_TOKEN` and `WORKERS_AI_ACCOUNT_ID` (never `CLOUDFLARE_API_TOKEN`) for real `npm run embed` / eval runs; optionally `EMBED_ORG_IDS`.
6. Set fresh Worker secrets and deploy only when explicitly asked (`npm run deploy` runs `npm run build:widgets` first):
   ```sh
   npx wrangler secret put BETTER_AUTH_SECRET
   npx wrangler secret put BETTER_AUTH_URL
   # BETTER_AUTH_URL: https://learn-mcp-step-09.noorulhuda682.workers.dev
   ```
7. After deploy, verify `/mcp` in Claude and ChatGPT (including that the OrdersTable widget renders and shows the text fallback), update live URL in `NOTES.md`, and tag/push in GitHub Desktop.

## Verification (Stages 2–3)

Run from `step-09-generative-ui-mcp-apps/` on 2026-12-23 (UTC):

```sh
npm run build:widgets && npm run typecheck && npm test
```

- `npm run build:widgets`: passed — built `dist/widgets/orders-table.html` (~469 KB) and `dist/widgets/smoke-test.html` (~463 KB), both self-contained HTML with inline JS/CSS.
- `npm run typecheck`: passed — `wrangler types`, root `tsc` (including test import of `.tsx` view) and `tsc -p widgets/tsconfig.json`.
- `npm test`: **23 test files, 138 tests passed** (127 from step 8 + 3 Stage 2 smoke tests + 8 Stage 3 tests).
- No deploy, commit, tag or push was run.
