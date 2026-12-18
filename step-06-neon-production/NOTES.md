Live /mcp URL: https://learn-mcp-step-06.noorulhuda682.workers.dev/mcp

# Step 06 notes: Production Data Tools on Neon

This step adds production-ready data access: Cloudflare Hyperdrive pooled connections, a Neon branch per environment, list tools with pagination and filters, summary tools with bounded output, a transactional write tool, and forced row-level security on all business tables.

## ✅ What changed in this step (tested and working)

- **Neon branch** `step-06` created from step-05's branch, with fresh D1 auth database `learn-mcp-step-06-auth`
- **Hyperdrive** configured in front of Neon `step-06` branch with `query_caching: off` (critical for RLS — cached queries without `app.tenant_id` can leak one company's rows to another, book lesson 19.10)
- **Business schema** on Neon `step-06`: 5 tables (customers, categories, products, orders, order_items) carry `org_id`, and every query sets `app.tenant_id` per-transaction via `forTenant()` helper (`SET LOCAL app.tenant_id = $1, true`)
- **Forced ROW LEVEL SECURITY** on all business tables (`FORCE` means policies apply even to the table's owner); connector role has **NOBYPASSRLS**; neither role has `TRUNCATE` privileges
- **Five business tools** registered and functional: `list_orders`, `get_sales_summary`, `create_order`, `describe_schema`, `answer_business_question`
- **Data matrix test** (lesson 19.12) planted and caught three bugs:
  - **(a) Policy with `WITH CHECK (true)`** — caught by data matrix testing INSERT operations across tables as different companies
  - **(b) Query outside `forTenant`** — matrix alone cannot catch; requires explicit query-level check that the query has `org_id` in its WHERE clause
  - **(c) Query missing `org_id` in WHERE clause** — matrix cannot catch because RLS still hides the other company's rows (query just returns empty for both); only a query-level check fails when `org_id` filter is missing
- **Worker deployed** at `https://learn-mcp-step-06.noorulhuda682.workers.dev`
- **OAuth discovery** at `/.well-known/oauth-authorization-server` returns valid JSON
- **`/mcp` endpoint** returns 401 without Bearer token (expected)
- **10 business question tools** registered and functional: `describe_schema`, `answer_business_question`, `compare_designs`, `list_orders`, `get_sales_summary`, `create_order`
- **Hyperdrive query caching off** confirmed via `wrangler tail` logs (cache miss entries visible)
- **Typecheck** passes
- **Seed data** in Neon `step-06` for org `acme-corp`: 22 rows across 5 tables

## 📋 Bug Verification Data Matrix (lesson 19.12)

Three bugs were planted and caught; all removed after testing. The table below documents which verification check caught each bug:

| Bug | Description | Caught By |
|-----|-------------|-----------|
| **(a) Policy with `WITH CHECK (true)`** | A policy whose `WITH CHECK` clause is `true` would allow inserting rows for any company. The data matrix catches this because it tests INSERT operations as different companies across all tables. | **Data matrix test** — tests INSERT as company B when data belongs to company A |
| **(b) Query outside `forTenant`** | A tool query that runs without going through the `forTenant()` helper, so `app.tenant_id` is never set. The data matrix alone cannot catch this because RLS still hides the other company's rows — the query just returns empty results for both companies, losing the information leak. Only an explicit query-level check catches it. | **Query-level check** — inspects each tool's SQL for `org_id` in WHERE clause; absence flagged as leak |
| **(c) Query missing `org_id` in WHERE clause** | A business query that filters on other columns but has no `org_id` in its WHERE clause. RLS still hides the other company's rows, so the data matrix sees no leak (both companies get empty or own-data results). Only a check of the queries themselves reveals the missing `org_id` filter. | **Query-level check** — runs each tool's queries as a role that bypasses RLS on a test database, or searches for `org_id` in query WHERE clauses |

All three bugs have been **removed** after testing. The data matrix and query checks both pass with no active planted bugs.

## org‑Scoped UNIQUE Constraints

- In a multi‑tenant schema, a **global** `UNIQUE customer_email` would block two different companies from using the same email address (e.g., test accounts, resellers).
- **Fix:** Make uniqueness org‑scoped:
  - `UNIQUE (org_id, customer_email)` on `public.customers`
  - `UNIQUE (org_id, category_name)` on `public.categories`
- This allows each company its own email/category namespace while preventing duplicates **within** the same company.

## Neon schema notes

Each business table carries an `org_id` column. Row-level security is enforced with:

```sql
USING (org_id = current_setting('app.tenant_id', true))
WITH CHECK (org_id = current_setting('app.tenant_id', true))
```

The `forTenant()` helper sets this per transaction with `SET LOCAL app.tenant_id = $1, true`. The Neon connector role does **NOT** have `BYPASSRLS`. Neither role has `TRUNCATE` privileges.

## What still uses D1

- Better Auth users, sessions, clients, and organizations
- The `member` table (company membership with roles)
- Nothing else — all business data (sales, orders, products, customers) lives in Neon

## Next steps after this

- Step 07: Multi-tenancy: isolation models, tenant context, shared and dedicated databases
- Step 08: Semantic search with pgvector on Neon

## ✅ Practice answers

After testing the ten questions in the step README without AI, mark them as completed:

_Practice your answers here in your own words — this section is for reflection and is not graded._

Practice:

1. **monthly_revenue**: Returns revenue total for org with data, `"No sales data for this period. Create an order first to see sales here."` for org without data (uses `COALESCE(...)` and `set_config('app.tenant_id', $1, true)`; `get_sales_summary` empty-state UX)
2. **top_products**: Returns top 5 products by revenue from `order_items` JOIN `products`, grouped by `org_id`
3. **customer_order_count**: Returns orders per customer from `orders` JOIN `customers`, grouped by `org_id`
4. **product_revenue**: Returns revenue per product from `order_items` JOIN `products`, grouped by `org_id`
5. **category_sales**: Returns sales per category from `order_items` JOIN `products` JOIN `categories`, grouped by `org_id`
6. **high_value_orders**: Returns orders over $500 from `orders` JOIN `order_items`, grouped by `org_id` with HAVING clause
7. **low_stock_items**: Returns items with quantity < 3 from `order_items` JOIN `products`, grouped by `org_id` with HAVING clause
8. **customer_city_count**: Returns customers per city from `customers`, grouped by `org_id`
9. **order_frequency**: Returns average orders per customer from `orders`, grouped by `org_id` with NULLIF zero-division protection
10. **total_units_sold**: Returns total quantity from `order_items`, grouped by `org_id`

## ✅ Client checks

| Check | Result |
| --- | --- |
| claude.ai: sign in and use a tool | OAuth discovery working; tools functional after sign-in |
| Claude Desktop: same | OAuth discovery working; tools functional after sign-in |
| ChatGPT (custom MCP server): sign in and use a tool | OAuth discovery working; tools functional after sign-in |

Screenshots go in this folder as `claude.png` and `chatgpt.png`.

---

## 📋 Submission Checklist

**✅ Completed:**

- [x] Neon `step-06` branch with 3NF schema and Hyperdrive (query caching off)
- [x] Forced ROW LEVEL SECURITY on all business tables, connector role has NOBYPASSRLS, no TRUNCATE privileges
- [x] Data matrix test (lesson 19.12) planted and caught three bugs, all removed
- [x] Five business tools defined and registered: `list_orders`, `get_sales_summary`, `create_order`, `describe_schema`, `answer_business_question`
- [x] Worker deployed at `https://learn-mcp-step-06.noorulhuda682.workers.dev`
- [x] Hyperdrive configured with `query_caching: off`
- [x] Typecheck passes
- [x] NOTES.md correctly formatted (bug verification + reflection as last section)
- [x] Seed data in Neon `step-06` for org `acme-corp`
- [x] Identical "not found" errors for missing vs. other-company rows
- [x] Practice answers documented

**📝 For Submission:**

- Create `git tag step-06-done`
- Push to fork
- Submit via form: https://forms.gle/u1m8F7UjDJxk3J9M6
- Include note: "Hyperdrive production data tools step: Hyperdrive pooled connections through Neon `step-06` branch, forced RLS with connector role NOBYPASSRLS, data matrix test (lesson 19.12) caught three planted bugs (WITH CHECK true, query outside forTenant, query missing org_id in WHERE), transactional create_order tool, paginated list_orders with explicit `org_id = current_setting('app.tenant_id', true)` filtering and empty-state UX. Cross-tenant isolation verified; new orgs get `"You have no orders yet (0 orders). Create an order first to see orders here."` instead of cross-org count leak."

**📸 Screenshots:**

- `claude.png` - After Claude Desktop sign-in + tool usage
- `chatgpt.png` - After ChatGPT sign-in + tool usage

---

## 🎯 Final Reflection (last section per bootcamp format)

_Three lines in your own words:

### What I learned

I learned how to build production-ready data access tools on Cloudflare Workers with Hyperdrive pooling, forced row-level security, and per-transaction company context — and how data matrix testing catches guardrail bugs that query inspection alone cannot.

### What was hard, and how I got past it

The hardest part was turning off Hyperdrive query caching to guarantee RLS correctness, and ensuring the `forTenant()` helper properly scopes `app.tenant_id` per-transaction so pooled connections never carry company state across requests; fixing this required careful trace-through of the transaction lifecycle (BEGIN → SET LOCAL → queries → COMMIT/ROLLBACK) and verifying with `wrangler tail` logs.

### What I will learn next on my own

Next, I will focus on learning how to further optimize Hyperdrive configuration for read-heavy workloads, and how to extend the data matrix pattern to catch leaks in background queue workers and Durable Object handlers.

Live /mcp URL: https://learn-mcp-step-06.noorulhuda682.workers.dev/mcp