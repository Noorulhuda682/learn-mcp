Planned /mcp URL: https://learn-mcp-step-09.noorulhuda682.workers.dev/mcp

# Step 09 notes: Generative UI with MCP Apps

## Status

Copied from `step-08-semantic-search-pgvector/` on 2026-12-23 (UTC).

- Stage 2 complete: React widget build pipeline (Vite + `vite-plugin-singlefile`) and `ui://` resource registration helper.
- Stage 3 complete: OrdersTable React widget linked to tenant-scoped `list_orders`.
- Stage 4 complete: SalesChart widget linked to `get_sales_summary` and OrderForm widget linked to `create_order` (submits back through `app.callServerTool` with live role/membership re-checks).
- Still to do: model-selection tuning and cross-client testing in Claude and ChatGPT.

## Stage 4 decisions

- Added `widgets/sales-chart.html` + `widgets/sales-chart/` (`data.ts`, `SalesChartView.tsx`, `main.tsx`, `sales-chart.css`):
  - Standard `useApp` with `onAppCreated` listeners for `toolresult`/`toolcancelled`, `useHostStyles` and shared `useSafeAreaInsets`; no client-specific APIs.
  - Parses `{ summary: [{ key, total }], group }` defensively and renders loading, empty, error and ready states with an accessible inline SVG bar chart plus a breakdown table. Untrusted keys/totals/messages render only as React text.
  - Host CSS variables, light/dark fallbacks, horizontal scroll and safe-area padding.
- Rewrote `src/tools/get_sales_summary.ts`:
  - Registered with `registerAppTool` and `_meta.ui.resourceUri = SALES_CHART_URI` (`ui://widgets/sales-chart.html`), Zod 4 `z.object` schemas, `readOnlyHint: true`, `openWorldHint: false`.
  - Fixed month query alias to `AS key` and cast/coalesce every total to text; kept text summary and `structuredContent: { summary, group }`.
  - Tenant-scoped via `db.withTenant()` plus explicit `org_id = current_setting('app.tenant_id', true)` and RLS.
- Added `widgets/order-form.html` + `widgets/order-form/` (`data.ts`, `OrderFormView.tsx`, `main.tsx`, `order-form.css`):
  - Listens for `toolinput` (prefill), `toolresult` and `toolcancelled`; submits through standard `app.callServerTool({ name: "create_order", arguments })`; standard `useHostStyles` and safe-area helpers.
  - DOM-free `data.ts` validates customer/product IDs, 1–10 unique items, whole-number quantities ≥ 1 and optional real `YYYY-MM-DD` dates; only sends `create_order` arguments, never org/user fields.
  - Renders loading, idle form, submitting, error and success states; all untrusted values and messages are React text.
- Rewrote `src/tools/create-order.ts`:
  - Registered with `registerAppTool` and `_meta.ui.resourceUri = ORDER_FORM_URI` (`ui://widgets/order-form.html`), Zod 4 `z.object` schemas, write annotations (`readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: false`, `openWorldHint: false`).
  - Live authority re-check via `currentRole(env.AUTH_DB, tenant.userId, tenant.orgId)` before the write: removed member or non-admin/demoted role gets a clear recoverable `403 Forbidden` tool error and no order is written.
  - Order + items remain in one tenant-scoped transaction; preserved error strings, string `unitPrice` values and `notify.resourcesChanged()` after commit.
- `src/ui/resources.ts`: added `SALES_CHART_URI`, `ORDER_FORM_URI`, `WIDGETS.salesChart` and `WIDGETS.orderForm` using `RESOURCE_MIME_TYPE` and strict `DENY_ALL_CSP`; `src/server.ts` passes env to `registerCreateOrder`.
- `src/tools/list-orders.ts`: description contrasts `list_orders` with `get_sales_summary`.

## Stage 3 decisions

- Added `widgets/orders-table.html` plus `widgets/orders-table/`:
  - `main.tsx` uses standard `@modelcontextprotocol/ext-apps/react` `useApp` with `onAppCreated` listeners for `toolresult`/`toolcancelled`, `useHostStyles`, and shared `useSafeAreaInsets`; no `window.openai` or client-specific APIs.
  - `data.ts` parses `structuredContent` and MCP error results into loading/error/ready view states.
  - `OrdersTableView.tsx` handles loading, empty, error and populated table states with accessible table markup. All order/customer fields render only as React text (no `innerHTML`/`dangerouslySetInnerHTML`).
  - `orders-table.css` uses host CSS variables with light/dark fallbacks, horizontal scrolling and safe-area padding through `.widget-shell`.
- Rewrote `src/tools/list-orders.ts` as a linked standard MCP App tool:
  - Registered with `registerAppTool` and `_meta.ui.resourceUri = ORDERS_TABLE_URI` (`ui://widgets/orders-table.html`).
  - Zod 4 `z.object` input/output schemas, read-only/non-open-world annotations, default limit 20 (max 50), date/customer/product filters and cursor pagination with an opaque base64 offset cursor. Invalid cursors return a recoverable tool error.
  - Always scoped to the verified tenant via `db.withTenant()` plus explicit `org_id = current_setting('app.tenant_id', true)` and RLS/org joins. No org/user IDs in inputs.
  - Uses real `orders`, `order_items`, `customers`, `products` columns; product filter uses `EXISTS` so totals/items stay complete; arrays returned via ordered `ARRAY_AGG`.
  - Always returns a concise text summary plus matching `structuredContent` (`orders`, `count`, optional `nextCursor`, `hasMore`) for text-only clients.
- Added `ordersTable` to `WIDGETS` in `src/ui/resources.ts` using `ORDERS_TABLE_URI`, `RESOURCE_MIME_TYPE` and strict `DENY_ALL_CSP`.
- Root `tsconfig.json` now sets `"jsx": "react-jsx"` so tests can import the `.tsx` view with `react-dom/server`; widget typecheck remains `tsc -p widgets/tsconfig.json`.

## Stage 2 decisions (already in place)

- Added runtime deps `@modelcontextprotocol/ext-apps@2.2.0`, `react@19.3.1`, `react-dom@19.3.1`; dev deps `vite@8.4.5`, `@vitejs/plugin-react@6.4.0`, `vite-plugin-singlefile@2.3.4`, `@types/react@19.3.4`, `@types/react-dom@19.3.0`. Peer compatibility confirmed; 0 vulnerabilities.
- `vite.config.ts` + `scripts/build-widgets.ts` build each `widgets/<name>.html` in its own Vite run into `dist/widgets/<name>.html`, ensuring single self-contained HTML bundles. `build:widgets` script; `deploy` runs it first; `predev`/`pretest` build widgets; `typecheck` includes widget `tsc`.
- Widgets import built HTML as text modules via Wrangler/vitest default `**/*.html` Text rule; `src/types/html.d.ts` supplies types. `wrangler.jsonc` documents this; no custom rules needed.
- Shared helpers: `widgets/shared/theme.ts` (safe-area CSS vars from standard host context and partial `hostcontextchanged`) and `widgets/shared/base.css` (transparent background, host token fallbacks, safe-area padding). Smoke-test widget remains available at `ui://widgets/smoke-test.html`.

## Tests

- `test/orders-table.test.ts` (7 tests): tool-to-widget `_meta.ui.resourceUri` linkage; resource list/read MIME type, CSP and exact HTML; cross-tenant `list_orders` isolation + text/structured payloads; cursor pagination and invalid cursor; loading/empty/error/populated rendering via `renderToStaticMarkup`; XSS escaping of untrusted names/products; result classification and malformed-data handling.
- `test/sales-chart.test.ts` (5 tests): `get_sales_summary`→SalesChart linkage/metadata; resource list/read MIME, CSP and exact HTML; cross-tenant summary isolation by month/product/customer and empty state; defensive parsing/error classification; loading/empty/error/ready rendering and XSS escaping.
- `test/order-form.test.ts` (8 tests): `create_order`→OrderForm linkage/metadata; resource list/read MIME, CSP and exact HTML; cross-tenant create/refusal with no leaks; live role/membership re-checks (plain member and demoted admin refused with no write, removed member gets HTTP 403); `callServerTool` argument/error/malformed handling and draft validation; loading/idle/submitting/error/success rendering and XSS escaping.
- `test/ui-resources.test.ts`: self-contained bundle checks for `orders-table.html`, `sales-chart.html` and `order-form.html`.
- Earlier tests from step 8 plus Stage 2 smoke tests remain passing.

## Verification

Run from `step-09-generative-ui-mcp-apps/` on 2026-12-23 (UTC):

- `npm run build:widgets`: passed — `dist/widgets/order-form.html` (~468 KB), `orders-table.html` (~458 KB), `sales-chart.html` (~459 KB), `smoke-test.html` (~452 KB), all self-contained.
- `npm run typecheck`: passed — Wrangler types, root `tsc`, widget `tsc`.
- `npm test`: **25 test files, 153 tests passed** (138 after Stage 3 + 5 SalesChart + 8 OrderForm + 2 bundle checks).
- Earlier setup: `npm install` passed with 0 vulnerabilities; local Postgres test DB `learn_mcp_step_09_test` created and migrated with `0001_business_schema`, `0003_rls_policies`, `0004_company_settings`, `0005_semantic_search` and `0006_semantic_search_hnsw`.

## Manual Cloudflare and Neon setup still required

- Create KV namespace `learn-mcp-step-09-notes` and replace the placeholder id in `wrangler.jsonc`.
- Create D1 database `learn-mcp-step-09-auth`, replace the placeholder `database_id`, and apply `migrations/` locally and remotely.
- Create Neon branch `step-09` from `step-08`, run `npm run migrate` against it (and any enterprise database), and create fresh caching-disabled Hyperdrive configs `learn-mcp-step-09` and `learn-mcp-step-09-enterprise`; replace both placeholder ids in `wrangler.jsonc`.
- Add `.env.workers-ai` with `WORKERS_AI_API_TOKEN` and `WORKERS_AI_ACCOUNT_ID` for real embedding runs.
- Set `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` as Worker secrets before deploying. Do not deploy until explicitly asked.
