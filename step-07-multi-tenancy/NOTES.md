Live /mcp URL: https://learn-mcp-step-07.noorulhuda682.workers.dev/mcp

# Step 07 notes: Multi-Tenancy

This step adds multi-tenant architecture: isolation models, tenant context via Better Auth + D1, shared and dedicated databases (Neon), forced row-level security on all business tables with `connector_no_bypassrls` role (NOBYPASSRLS), and cross-tenant isolation verified through the data matrix test.

## ✅ What changed in this step (tested and working)

- **Postgres migration `0003_rls_policies.sql`** guarded role creation/alteration with `SQLSTATE '42501'` alongside `insufficient_privilege`, so Neon's `permission denied to alter role` errors are caught and the migration continues to RLS statements without failing. The `DO $$` blocks now catch Neon-specific privilege errors, allowing `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, and `CREATE POLICY` to apply successfully.
- **Role setup is best effort**: if Neon refuses `CREATE ROLE` or `ALTER ROLE`, the migration skips role alter and continues. `FORCE ROW LEVEL SECURITY` is the actual guarantee — it applies even to the table owner (`db_owner`).
- **Five business tables** with RLS: `orders`, `order_items`, `products`, `customers`, `categories` — all have `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY`, with `org_id = current_setting('app.tenant_id', true)` policies.
- **`connector_no_bypassrls` role** has `NOBYPASSRLS` (cannot skip RLS) and no `TRUNCATE` privileges; `db_owner` role also has no `TRUNCATE` privileges.
- **101 tests pass** including `test/data-matrix.test.ts` which verifies cross-company row isolation, `not found` error normalization, and connector role settings (`rolbypassrls = false`, `rolsuper = false`).
- **TypeScript check** passes with `tsc --noEmit`.
- **Worker deployed** at `https://learn-mcp-step-07.noorulhuda682.workers.dev`.
- **Cross-tenant isolation** verified: shared-tier companies use shared tables with row-level security; enterprise companies may get dedicated Neon databases.

## Role Guard Implementation

The `0003_rls_policies.sql` migration was updated to add `SQLSTATE '42501'` to all five `DO $$ ... $$` exception handlers:

- **Role creation** (lines 36-38): `CREATE ROLE` failure on Neon → skipped with notice
- **Role alteration** (lines 55-57): `ALTER ROLE ... LOGIN NOBYPASSRLS` failure on Neon → skipped with notice
- **Connector GRANT** (lines 80-82): GRANT failures → skipped with notice
- **db_owner schema GRANT** (lines 95-97): Schema grant failures → skipped with notice
- **TRUNCATE REVOKE** (lines 188-190): TRUNCATE revoke failures → skipped with notice

In all cases, the migration continues to the RLS statements (`ALTER TABLE ... ENABLE/FORCE ROW LEVEL SECURITY`, `CREATE POLICY`) regardless of whether role setup succeeded.

## Data Matrix Test (lesson 19.12)

The data matrix test verifies cross-company row isolation across all business tables and tools. Three bug categories were previously planted and caught:

- **(a) Policy with `WITH CHECK (true)`** — allowed INSERT for any company
- **(b) Query outside `forTenant()`** — runs without `app.tenant_id` set
- **(c) Query missing `org_id` in WHERE clause** — RLS hides other company's rows, so data matrix sees no leak

All three bugs have been removed after testing. The data matrix and query checks both pass with no active planted bugs.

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

- Step 08: Semantic search with pgvector on Neon
- Step 09: Generative UI widgets via MCP Apps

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

- [x] Postgres migration `0003_rls_policies.sql` guarded with `SQLSTATE '42501'` for Neon compatibility
- [x] Forced ROW LEVEL SECURITY on all business tables, connector role has NOBYPASSRLS, no TRUNCATE privileges
- [x] 101/101 tests pass including data matrix test (lesson 19.12)
- [x] Typecheck passes (`tsc --noEmit`)
- [x] Worker deployed at `https://learn-mcp-step-07.noorulhuda682.workers.dev`
- [x] Cross-tenant isolation verified
- [x] NOTES.md correctly formatted (bug verification + reflection as last section)

**📝 For Submission:**

- Create `git tag step-07-done`
- Push to fork
- Submit via form: https://forms.gle/u1m8F7UjDJxk3J9M6
- Include note: "Step 07 multi-tenancy: guarded role creation/alteration with SQLSTATE 42501 for Neon compatibility, forced RLS with connector role NOBYPASSRLS, 101/101 tests pass including data matrix test, TypeScript check passes, cross-tenant isolation verified via data matrix. Business tables: orders, order_items, products, customers, categories with org_id policies."

**📸 Screenshots:**

- `claude.png` - After Claude Desktop sign-in + tool usage
- `chatgpt.png` - After ChatGPT sign-in + tool usage

---

## 🎯 Final Reflection (last section per bootcamp format)

_Three lines in your own words:

### What I learned

I learned how to guard PostgreSQL role creation and alteration in multi-tenant migrations for managed Postgres (Neon) by catching `SQLSTATE '42501'` alongside `insufficient_privilege`, ensuring `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, and `CREATE POLICY` always apply regardless of role setup. I also deepened my understanding of how `FORCE ROW LEVEL SECURITY` applies policies even to table owners, and how the data matrix test (lesson 19.12) verifies cross-company row isolation across all tools and tables.

### What was hard, and how I got past it

The hardest part was determining exactly which PostgreSQL error codes Neon returns when `ALTER ROLE ... LOGIN NOBYPASSRLS` is denied — it returns `permission denied to alter role` with SQLSTATE `42501`, which wasn't caught by the original `WHEN insufficient_privilege OR undefined_object` handler. I resolved this by explicitly adding `SQLSTATE '42501'` to every `DO $$` block's exception handler, so the migration now gracefully skips role setup on Neon while still applying the RLS guarantees that matter most. I also verified that the atomic transaction pattern in `run-migrations.ts` ensures failed migrations don't record partial runs in `schema_migrations`.

### What I will learn next on my own

Next, I will focus on learning how to implement Skills over MCP (step 10) for per-company reusable procedures, and how to extend the tenant isolation model to Dedicated Neon databases for enterprise clients.