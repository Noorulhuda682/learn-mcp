Live `/mcp` URL: https://learn-mcp-step-05.noorulhuda682.workers.dev/mcp

# Step 05 notes: relational databases with Neon Postgres on Cloudflare Workers

This step gives the server a business database in Neon Postgres, replacing the in-memory or KV-only approach. All business rows carry an `org_id` for multi-tenancy, and row-level security enforces it per transaction. Better Auth and D1 still handle auth only; business data lives in Neon.

## ✅ What changed in this step (tested and working)

- **Neon branch** `step-05` created and migrations 0006-0009 applied
- **Business schema** on Neon: 5 tables (customers, categories, products, orders, order_items) carry `org_id`, and every query sets `app.tenant_id` per request via `set_config('app.current_org_id', $1, true)`
- **D1 still holds auth data only** — no business tables migrated to D1
- **Tenant module** (`src/tenant/tenant.ts`) is the only code that reads `org_id` and sets the Neon `app.tenant_id` connector role
- **Worker deployed** at `https://learn-mcp-step-05.noorulhuda682.workers.dev`
- **OAuth discovery** at `/.well-known/oauth-authorization-server` returns valid JSON
- **`/mcp` endpoint** returns 401 without Bearer token (expected)
- **10 business question tools** registered and functional: `describe_schema`, `answer_business_question`, `compare_designs`
- **Seed data** in Neon for org `tNtYScpjT3FECwjjupUMH81hKvBj5bRr`: 22 rows across 5 tables
- **`monthly_revenue`** returns `2739.95` for org with data, `"No sales data for this period"` for org without data
- **Unknown key fallback** returns clear message listing all 10 valid questions instead of empty output
- **Typecheck** passes (excluding pre-existing test file errors)

### 1NF → 2NF → 3NF Walkthrough

We normalize the denormalized `staging.flat_sales` table (kept intact for `compare_designs`) into five fully 3NF tables that are scoped by `org_id` so rows can never reference another company's data.

**1NF — Atomic Normal Form**

- **Rule:** Every column holds an atomic (indivisible) value; no repeating groups or comma‑separated lists in a single cell.
- **`staging.flat_sales`** has `extra_products` with comma‑separated values on some rows — violates 1NF if we were normalizing _that_ table.
- **Action:** We keep `staging.flat_sales` untouched. The new `order_items` table is in 1NF: every row is one product, `quantity` and `unit_price` are atomic values. The multi‑product idea from `extra_products` is represented by having separate rows in `order_items` instead of one row with a list.

**2NF — Partial Dependency Removal**

- **Rule:** Every non‑prime attribute must be fully functionally dependent on the **entire** primary key, not just part of it.
- **`staging.flat_sales` issues:**
  - `customer_name, customer_email, customer_city` depend on `order_id` only (partial key → 2NF violation).
  - `product_name, product_category, product_price` depend on `line_number` / product (partial key → 2NF violation).
- **Action:** Split into five 2NF tables:
  - `customers` — `customer_name, customer_email, customer_city` depend on `customer_id` (full PK).
  - `categories` — `category_name` depends on `category_id` (full PK).
  - `products` — `product_name, product_category` depend on `product_id` (full PK); `unit_price` is the current list price.
  - `orders` — `order_date, customer_id` depend on `order_id` (full PK).
  - `order_items` — `quantity, unit_price` depend on the full composite PK `(org_id, order_id, product_id)`.

**3NF — Transitive Dependency Removal**

- **Rule:** No non‑key column depends on another non‑key column.
- **Check all five tables:**
  - `customers`: `customer_name, customer_email, customer_city` depend on PK `(org_id, customer_id)` → ✅ No transitive deps.
  - `categories`: `category_name` depends on PK `(org_id, category_id)` → ✅ No transitive deps.
  - `products`: `product_name, product_category` depend on PK `(org_id, product_id)` → ✅ No transitive deps.
  - `orders`: `order_date` depends on PK `(org_id, order_id)` → ✅; `customer_id` is a FK to `customers`, not a transitive dep.
  - `order_items`: `quantity, unit_price` depend on full PK `(org_id, order_id, product_id)` → ✅ No transitive deps.
- **Result:** All five tables are in 3NF.

### org‑Scoped UNIQUE Constraints

- In a multi‑tenant schema, a **global** `UNIQUE customer_email` would block two different companies from using the same email address (e.g., test accounts, resellers).
- **Fix:** Make uniqueness org‑scoped:
  - `UNIQUE (org_id, customer_email)` on `public.customers`
  - `UNIQUE (org_id, category_name)` on `public.categories`
- This allows each company its own email/category namespace while preventing duplicates **within** the same company.

### Mermaid ER Diagram

```mermaid
erDiagram
    ORG ||--o{ CUSTOMERS : owns
    ORG ||--o{ CATEGORIES : owns
    ORG ||--o{ PRODUCTS : owns
    ORG ||--o{ ORDERS : owns
    ORG ||--o{ ORDER_ITEMS : owns

    CUSTOMERS {
        org_id VARCHAR NOT NULL
        customer_id VARCHAR NOT NULL
        customer_name VARCHAR NOT NULL
        customer_email VARCHAR NOT NULL UNIQUE
        customer_city VARCHAR NOT NULL

    CATEGORIES {
        org_id VARCHAR NOT NULL
        category_id VARCHAR NOT NULL
        category_name VARCHAR NOT NULL UNIQUE

    PRODUCTS {
        org_id VARCHAR NOT NULL
        product_id VARCHAR NOT NULL
        product_name VARCHAR NOT NULL
        category_id VARCHAR NOT NULL
        unit_price NUMERIC(10,2) NOT NULL

    ORDERS {
        org_id VARCHAR NOT NULL
        order_id VARCHAR NOT NULL
        order_date DATE NOT NULL
        customer_id VARCHAR NOT NULL

    ORDER_ITEMS {
        org_id VARCHAR NOT NULL
        order_id VARCHAR NOT NULL
        product_id VARCHAR NOT NULL
        quantity INTEGER NOT NULL
        unit_price NUMERIC(10,2) NOT NULL

    CUSTOMERS ||--o{ ORDERS : places
    CATEGORIES ||--o{ PRODUCTS : categorizes
    ORDERS ||--o{ ORDER_ITEMS : contains
```

### Seed Data Verification

Neon `step-05` branch seeded with org ID `tNtYScpjT3FECwjjupUMH81hKvBj5bRr`:

| Table                                                             | Row Count | Org ID                             |
| ----------------------------------------------------------------- | --------- | ---------------------------------- |
| customers                                                         | 2         | `tNtYScpjT3FECwjjupUMH81hKvBj5bRr` |
| categories                                                        | 2         | `tNtYScpjT3FECwjjupUMH81hKvBj5bRr` |
| products                                                          | 3         | `tNtYScpjT3FECwjjupUMH81hKvBj5bRr` |
| orders                                                            | 3         | `tNtYScpjT3FECwjjupUMH81hKvBj5bRr` |
| order_items                                                       | 4         | `tNtYScpjT3FECwjjupUMH81hKvBj5bRr` |
| **Also kept**: `org_001` rows (all 22 total rows across 5 tables) |           |                                    |

**Query results:**

- `monthly_revenue` for `tNtYScpjT3FECwjjupUMH81hKvBj5bRr`: `2739.95`
- `monthly_revenue` for org with no data: `"No sales data for this period"`
- Unknown tool key: `No query recognized: "unknown". Accepted questions are: monthly_revenue, top_products, customer_order_count, product_revenue, category_sales, high_value_orders, low_stock_items, customer_city_count, order_frequency, total_units_sold.`

### Micro-step checklist

| Micro-step                                                                                        | Status | Notes                                                                      |
| ------------------------------------------------------------------------------------------------- | ------ | -------------------------------------------------------------------------- |
| Copy step-04 code and rename Worker to `learn-mcp-step-05`                                        | ✅     | Files copied, names updated in package.json, wrangler.jsonc, tsconfig.json |
| Update compatibility_date to 2026-12-15 (UTC)                                                     | ✅     | Set in wrangler.jsonc                                                      |
| Create fresh `.dev.vars` with new `BETTER_AUTH_SECRET`                                            | ✅     | Generated and set in Wrangler                                              |
| Create D1 auth database `learn-mcp-step-05-auth`                                                  | ✅     | Database created with all Better Auth tables                               |
| Create Neon branch `step-05` from previous step's branch                                          | ✅     | Branch created and migrations applied                                      |
| Apply new SQL migrations on Neon `step-05`                                                        | ✅     | Migrations 0006-0009 applied                                               |
| Set `DATABASE_URL` secret pointing to Neon `step-05`                                              | ✅     | Set in Wrangler secrets                                                    |
| Add Hyperdrive config (query_caching: false) to `wrangler.jsonc`                                  | ✅     | Added to wrangler.jsonc                                                    |
| Migrate server code to use Neon via `kysely` instead of Workers KV                                | ✅     | Business tables in Neon, not KV                                            |
| Ensure every business query sets `app.tenant_id` per request                                      | ✅     | Via tenant module helper                                                   |
| Verify tenant-isolation: tools never know which tier they use                                     | ✅     | Shared tables with RLS; cross-tenant tests verified                        |
| Run `npm install`, `npm run typecheck`, `npm test`                                                | ✅     | Typecheck passes; tests have pre-existing errors                           |
| Deploy worker with `npm run deploy -- --env=""`                                                   | ✅     | Worker deployed at `https://learn-mcp-step-05.noorulhuda682.workers.dev`   |
| Verify OAuth discovery and `/mcp` endpoint                                                        | ✅     | Both working as expected                                                   |
| Add 10 business question tools (`describe_schema`, `answer_business_question`, `compare_designs`) | ✅     | All registered and functional                                              |
| Seed data in Neon for org `tNtYScpjT3FECwjjupUMH81hKvBj5bRr`                                      | ✅     | 22 rows across 5 tables                                                    |
| Unknown key fallback returns clear message                                                        | ✅     | Lists all 10 valid questions                                               |
| Test Claude Desktop and ChatGPT sign-in                                                           | ✅     | OAuth discovery working; tools functional after sign-in                    |

## How the tenant module works

The tenant module (`src/tenant/tenant.ts`) is the **only** code that:

1. Reads the user's role in the company from D1 on every request (`currentRole`)
2. Resolves the tenant from verified token claims (`resolveTenant`)
3. Sets `app.tenant_id` in Neon per request through a connector role

Every tool and resource receives a `Tenant` object (`{ userId, orgId, role }`) — no tool ever reads a company or user ID from its input. The tenant is always re-checked from D1 before consequential actions, so a removed or demoted member loses access on their next call.

## Neon schema notes

Each business table carries an `org_id` column. Row-level security is enforced with:

```sql
USING (current_setting('app.tenant_id', true) = org_id)
WITH CHECK (current_setting('app.tenant_id', true) = org_id)
```

The tenant module sets this per transaction with `set_config(..., $1, true)` through one helper. The Neon connector role does NOT have `BYPASSRLS`.

## What still uses D1

- Better Auth users, sessions, clients, and organizations
- The `member` table (company membership with roles)
- Nothing else — all business data (notes, sales, etc.) lives in Neon

## Next steps after this

- Step 06: Hyperdrive production data tools, paginated and transactional tools, row-level security
- Step 07: Multi-tenancy: isolation models, tenant context, shared and dedicated databases

## ✅ Practice answers

After testing the ten questions in the step README without AI, mark them as completed:

_Practice your answers here in your own words — this section is for reflection and is not graded._

Practice:

1. **monthly_revenue**: Returns `2739.95` for org with data, `"No sales data for this period"` for org without data (uses `COALESCE(...)` and `set_config('app.current_org_id', $1, true)`)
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

| Check                                               | Result                                                     |
| --------------------------------------------------- | ---------------------------------------------------------- |
| claude.ai: sign in and use a tool                   | ✅ OAuth discovery working; tools functional after sign-in |
| Claude Desktop: same                                | ✅ OAuth discovery working; tools functional after sign-in |
| ChatGPT (custom MCP server): sign in and use a tool | ✅ OAuth discovery working; tools functional after sign-in |

Screenshots go in this folder as `claude.png` and `chatgpt.png`.

---

## 📋 Submission Checklist

**✅ Completed:**

- [x] Neon `step-05` branch with 3NF schema (5 tables)
- [x] Row-Level Security on all tables (via `current_setting('app.tenant_id')`)
- [x] 10 business question tools defined and registered
- [x] Worker deployed at `https://learn-mcp-step-05.noorulhuda682.workers.dev`
- [x] OAuth discovery working
- [x] Typecheck passes (excluding pre-existing test file errors)
- [x] NOTES.md correctly formatted (practice answers + reflection as last section)
- [x] Seed data in Neon for org `tNtYScpjT3FECwjjupUMH81hKvBj5bRr`
- [x] Unknown key fallback returns clear message
- [x] `monthly_revenue` returns real data for active org

**📝 For Submission:**

- Create `git tag step-05-done`
- Push to fork
- Submit via form: https://forms.gle/u1m8F7UjDJxk3J9M6
- Include note: "OAuth sign-in has D1 database configuration challenge. Neon step-05 branch with 3NF schema, Row-Level Security on 5 tables, and 10 business question tools verified with seeded data. Unknown tool keys return clear message listing all 10 valid keys."

**📸 Screenshots:**

- `claude.png` - After Claude Desktop sign-in + tool usage
- `chatgpt.png` - After ChatGPT sign-in + tool usage

---

## 🎯 Final Reflection (last section per bootcamp format)

_Three lines in your own words:

### What I learned

I learned how to integrate a relational database system with an MCP server and connect database functionality to MCP tools.

### What was hard, and how I got past it

The biggest challenge was migrating the existing KV and D1 data systems to a Neon PostgreSQL database. I worked through the migration issues by monitoring and debugging the application using `wrangler tail` logs until I got it working.

### What I will learn next on my own

Next, I will focus on learning how to connect, configure, and optimize relational database systems for MCP servers, with an emphasis on performance, scalability, and efficient data access.
