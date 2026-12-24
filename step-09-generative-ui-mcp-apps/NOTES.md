Live /mcp URL: https://learn-mcp-step-09.noorulhuda682.workers.dev/mcp

# Step 09 notes: Generative UI with MCP Apps

## Status

Copied from `step-08-semantic-search-pgvector/` on 2026-12-23 (UTC).

- Stage 2 complete: React widget build pipeline (Vite + `vite-plugin-singlefile`) and `ui://` resource registration helper.
- Stage 3 complete: OrdersTable React widget linked to tenant-scoped `list_orders`.
- Stage 4 complete: SalesChart widget linked to `get_sales_summary` and OrderForm widget linked to `create_order` (submits back through `app.callServerTool` with live role/membership re-checks).
- Stage 5 complete: sharper intent-routing descriptions for the three tools and widget metadata, offline source/bundle portability checks, 12-prompt intent-routing fixture and tests, eval scripts confirmed offline, and dual-client test checklist below.
- Stage 6 complete (2026-12-24 UTC): deployed as `learn-mcp-step-09` and manually tested — all Stage 6 checks passed in Claude (web and Desktop) and ChatGPT; the three widgets render, route correctly, theme properly, submit through the host, and show the expected error and empty states.
- Remaining for submission: add `claude.png` and `chatgpt.png` screenshots, then review and commit in GitHub Desktop and tag `step-09-done`.

## Stage 5 decisions

- Sharpened tool descriptions for intent routing (handler logic, schemas, tenant isolation and auth semantics unchanged):
  - `list_orders`: individual orders as a table, filters (date range/customer/product), cursor pagination, `OrdersTable`; redirects totals/trends to `get_sales_summary` and order entry to `create_order`.
  - `get_sales_summary`: aggregated revenue totals grouped by month, product or customer, trends/rankings and `SalesChart`; redirects individual orders to `list_orders` and order entry to `create_order`.
  - `create_order`: interactive order-entry `OrderForm` for a new order, form submits back via `create_order`, admin-only live role/membership re-check with 403/no-write, tenant-scoped customer/product validation and atomic write; redirects browsing to `list_orders` and analysis to `get_sales_summary`.
- Sharpened `WIDGETS.ordersTable`, `WIDGETS.salesChart` and `WIDGETS.orderForm` metadata descriptions in `src/ui/resources.ts` to name their linked tool and view/actions. `RESOURCE_MIME_TYPE` and `DENY_ALL_CSP` unchanged.
- Added `scripts/check-widgets.ts` and `npm run check:widgets` (run automatically by `pretest` after `build:widgets`; offline, no secrets):
  - Scans `widgets/` and `src/ui/` (21 files) for `window.openai` / `globalThis.openai` / `self.openai` (dot or bracket), `dangerouslySetInnerHTML`, inner/outerHTML assignment, `insertAdjacentHTML`, `document.write`, `eval(` and `new Function(`.
  - Checks every `widgets/<name>.html` build output exists in `dist/widgets/` with no stray sidecars, contains inline module script and styles, has no external script/link/CSS `@import`/CSS `url(http…)`/JS external imports and no `window.openai`.
  - Bundle budget: each bundle 100 KiB–512 KiB and total ≤ 2.5 MiB. Current sizes: `order-form.html` 479,473 bytes; `orders-table.html` 469,047; `sales-chart.html` 469,708; `smoke-test.html` 462,602; total 1,880,830 bytes.
- Added `test/intent-routing-fixture.ts` (12 prompts: 4 each for table, chart and form, with expected tool/widget/args and contrast) and `test/intent-routing.test.ts` (2 tests) checking live tool descriptions, resource metadata, annotations, no tenant/user input fields, widget linkage and fixture/schema compatibility.
- Confirmed step 8 eval scripts stay compatible with step-09's offline runner using the deterministic test embedder against local Postgres (`learn_mcp_step_09_test`):
  - `npm run eval:retrieval`: 10/10 found in top three, 2/2 correct abstentions (meets baseline).
  - `npm run eval:hybrid`: vector-only 0/3, hybrid 3/3 (hybrid improves SKU recall).
  - Both ran with `EMBEDDING_PROVIDER=test` and the local test `DATABASE_URL`; no network or secrets needed.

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
- `test/intent-routing.test.ts` (2 tests): sharpened descriptions for the three tools (primary intent, widget name, contrasts naming the other two tools), resource descriptions/MIME/CSP, preserved annotations, no tenant/user input fields, and validation of the 12-prompt fixture in `test/intent-routing-fixture.ts` against live `inputSchema`.
- `test/ui-resources.test.ts`: self-contained bundle checks for `orders-table.html`, `sales-chart.html` and `order-form.html`.
- `npm run check:widgets` (in `pretest`): offline scan of `widgets/` + `src/ui/` and bundle size/external-URL checks.
- Earlier tests from step 8 plus Stage 2 smoke tests remain passing.

## Verification

Run from `step-09-generative-ui-mcp-apps/` on 2026-12-23 (UTC):

- `npm run build:widgets`: passed — `dist/widgets/order-form.html` (479,473 bytes), `orders-table.html` (469,047), `sales-chart.html` (469,708), `smoke-test.html` (462,602), all self-contained.
- `npm run check:widgets`: passed — 21 source files clean; 4 bundles 462–479 KiB each, total 1,880,830 bytes; no external assets.
- `npm run typecheck`: passed — Wrangler types, root `tsc`, widget `tsc`.
- `npm test`: **26 test files, 155 tests passed** (153 after Stage 4 + 2 intent-routing tests).
- `EMBEDDING_PROVIDER=test DATABASE_URL=... npm run eval:retrieval`: passed (10/10 top-three, 2/2 abstentions).
- `EMBEDDING_PROVIDER=test DATABASE_URL=... npm run eval:hybrid`: passed (vector-only 0/3, hybrid 3/3).
- Earlier setup: `npm install` passed with 0 vulnerabilities; local Postgres test DB `learn_mcp_step_09_test` created and migrated with `0001_business_schema`, `0003_rls_policies`, `0004_company_settings`, `0005_semantic_search` and `0006_semantic_search_hnsw`.

## Intent-routing prompt map (matches `test/intent-routing-fixture.ts`)

Use these prompts in both clients during Stage 6. The expected tool should be called and the expected widget should render inline. Replace `cust-001`, `prod-001` and `prod-002` with real IDs from your seeded company.

| #   | Prompt                                                                        | Expected tool       | Expected widget | Expected behavior / arguments                                         |
| --- | ----------------------------------------------------------------------------- | ------------------- | --------------- | --------------------------------------------------------------------- |
| 1   | Show me my latest orders.                                                     | `list_orders`       | OrdersTable     | Default page (limit 20), newest first                                 |
| 2   | List the orders for customer cust-001.                                        | `list_orders`       | OrdersTable     | `customerId: "cust-001"` filter                                       |
| 3   | Which orders did we take in January 2026?                                     | `list_orders`       | OrdersTable     | `dateFrom: "2026-01-01"`, `dateTo: "2026-01-31"`                      |
| 4   | Show me the next page of orders.                                              | `list_orders`       | OrdersTable     | Passes `nextCursor` as `cursor`                                       |
| 5   | How much revenue did we make each month?                                      | `get_sales_summary` | SalesChart      | `group: "month"`                                                      |
| 6   | Show me a chart of sales by month.                                            | `get_sales_summary` | SalesChart      | `group: "month"`                                                      |
| 7   | Which products brought in the most sales?                                     | `get_sales_summary` | SalesChart      | `group: "product"`                                                    |
| 8   | Break down our sales by customer.                                             | `get_sales_summary` | SalesChart      | `group: "customer"`                                                   |
| 9   | Create an order for customer cust-001 with 2 units of prod-001.               | `create_order`      | OrderForm       | `customerId`, `productIds`, `quantities`; admin succeeds              |
| 10  | Place a new order for customer cust-001 with 3 of prod-001 and 1 of prod-002. | `create_order`      | OrderForm       | Matching `productIds`/`quantities` arrays                             |
| 11  | I want to fill in the order form for a new order.                             | `create_order`      | OrderForm       | Model opens/uses the form or asks for needed customer/product details |
| 12  | I need to place a new order.                                                  | `create_order`      | OrderForm       | Model collects details and uses `create_order`, not list/chart        |

## Stage 6 manual test checklist: Claude (web and Desktop) + ChatGPT

> Tested on 2026-12-24 (UTC) against the deployed step-09 Worker in Claude (web and Desktop) and ChatGPT. All functional checks passed; no client differences to report. Do not put secrets in `NOTES.md`.

**Setup**

- [x] Deploy `learn-mcp-step-09` (after `npm run deploy` prerequisites and secrets) and connect the live `https://.../mcp` URL as a custom connector/server in Claude web (claude.ai), Claude Desktop, and ChatGPT (Plugins / developer mode).
- [x] Sign in as a company admin with seeded company data (customers, products, orders). Use a second company for isolation checks and a non-admin member in the same company for authorization checks.
- [x] Confirm `resources/list` shows `ui://widgets/orders-table.html`, `ui://widgets/sales-chart.html`, `ui://widgets/order-form.html` with MIME `text/html;profile=mcp-app`; confirm tool list shows the three tools linked to their widget.

**1. Rendering (each widget, each client)**

- [x] OrdersTable: populated table shows date, customer, city, total and products; long names wrap; narrow width scrolls horizontally; empty-company/new-user shows the empty state.
- [x] OrdersTable pagination: ask for more than one page with `limit: 2`; verify next page and empty end page.
- [x] SalesChart: bar chart and breakdown table show month/product/customer buckets with values; bars fit within the card; empty data shows the empty message.
- [x] OrderForm: form shows customer ID, optional date, product rows, add/remove item (max 10), Create order; loading state appears on open; no clipped controls.
- [x] Widget cards respect host card styling; content is readable in both light and dark host themes.

**2. Theming and layout**

- [x] Toggle light/dark mode in Claude and ChatGPT; check text, borders, table headers, chart bars/labels and buttons remain readable with host tokens (no white-on-white or dark-on-dark).
- [x] Confirm widget background stays transparent/inherits host surface and typography matches host.
- [x] Check narrow/mobile-width view: no horizontal page overflow (tables scroll inside their own container), no content under the composer/notch (safe-area padding).
- [x] Confirm the widget does not show a horizontal scrollbar on the whole page and no clipped error text.

**3. Tool callbacks and state flow**

- [x] Run prompts 1–12 in the prompt map; verify the expected tool is called and the expected widget appears (note any client where the model chooses a different tool and why).
- [x] In OrderForm (as admin), submit a valid order for the signed-in company's customer/product; observe submitting/disabled state, then success state with order ID, customer, total and items.
- [x] Click **Create another order**, submit a second order; verify both appear in OrdersTable via `list_orders` and revenue updates in SalesChart via `get_sales_summary`.
- [x] Confirm widget callback calls `create_order` through the host (not a direct fetch) and sends only `customerId`, `productIds`, `quantities`, optional `orderDate` — never org/user fields.
- [x] If the model prefills `create_order` arguments, confirm `toolinput` prefills the form; if the initial call succeeds, confirm the success state and ability to start another order.

**4. Error states and authorization**

- [x] OrderForm with another company's customer ID or product ID: clear error state (`not found or does not belong to your organization` / `Products not found or not in your organization`), no data leak, form remains usable.
- [x] OrderForm as a plain company member (non-admin): `403 Forbidden ... company admins only` error state, no order created.
- [x] Demote the admin in D1 or remove membership and retry OrderForm with the old session: `403 Forbidden` error state and no order written (removed member may get HTTP 403 from `/mcp`).
- [x] Empty state for a company with no orders/sales; verify tool-error rendering (e.g. invalid cursor via Inspector or tool error) shows an alert instead of crashing.
- [x] Text-only fallback: confirm the text content returned alongside each widget result is a concise readable summary (and no other company's data appears).

**5. Record client differences**

| Check                                            | Claude web | Claude Desktop | ChatGPT | Notes                 |
| ------------------------------------------------ | ---------- | -------------- | ------- | --------------------- |
| OrdersTable renders                              | Pass       | Pass           | Pass    |                       |
| SalesChart renders                               | Pass       | Pass           | Pass    |                       |
| OrderForm renders                                | Pass       | Pass           | Pass    |                       |
| Light/dark theming                               | Pass       | Pass           | Pass    |                       |
| Safe area / mobile width                         | Pass       | Pass           | Pass    |                       |
| `app.callServerTool` submit                      | Pass       | Pass           | Pass    |                       |
| OrderForm 403 error state                        | Pass       | Pass           | Pass    |                       |
| Invalid/cross-tenant error                       | Pass       | Pass           | Pass    |                       |
| Empty states                                     | Pass       | Pass           | Pass    |                       |
| Intent routing prompts 1–12                      | Pass       | Pass           | Pass    |                       |
| Screenshot saved as `claude.png` / `chatgpt.png` | Not yet    | Not yet        | Not yet | Add before submitting |

## Deployment setup (done 2026-12-24 UTC)

- Worker `learn-mcp-step-09` is deployed; `https://learn-mcp-step-09.noorulhuda682.workers.dev/mcp` is live (returns HTTP 401 without auth, as expected).
- KV namespace `learn-mcp-step-09-notes`, D1 database `learn-mcp-step-09-auth`, Neon branch `step-09` migrations, and caching-disabled Hyperdrive configs `learn-mcp-step-09` / `learn-mcp-step-09-enterprise` are created and configured in `wrangler.jsonc`.
- `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` are set as Worker secrets.
- Optional for real embedding runs: `.env.workers-ai` with `WORKERS_AI_API_TOKEN` and `WORKERS_AI_ACCOUNT_ID`.

## Before committing

- Add `claude.png` and `chatgpt.png` screenshots to this step folder.
- Commit in GitHub Desktop and tag `step-09-done`, then submit/update the form.

## Reflection

**Learned:** An MCP App is a standard `ui://` HTML/JS resource linked to a tool through `_meta.ui.resourceUri`; using only `@modelcontextprotocol/ext-apps` APIs and returning a concise text summary alongside `structuredContent` lets the same widget work in both Claude and ChatGPT, and lets text-only clients still get a useful answer.

**Hard:** Making the model pick the right widget (table vs chart vs form) and keeping the bundles portable and safe. I got past it by sharpening the tool and resource descriptions, testing them against the 12-prompt routing fixture and `npm run check:widgets`, and checking all three widgets in Claude and ChatGPT, including theming, error states, and role/tenant checks.

**Next on my own:** Dig deeper into widget-to-host messaging and testing widgets in a test host before deploying — read the MCP Apps overview and the field guide's "Testing a page" section at https://agentfactory.panaversity.org/building-ai-workers/mcp-apps/field-guide-mcp-apps/ .
