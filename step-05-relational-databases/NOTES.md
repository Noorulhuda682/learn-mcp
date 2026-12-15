Live `/mcp` URL: https://learn-mcp-step-05.noorulhuda682.workers.dev/mcp

# Step 05 notes: relational databases with Neon Postgres on Cloudflare Workers

This step gives the server a business database in Neon Postgres, replacing the in-memory or KV-only approach. All business rows carry an `org_id` for multi-tenancy, and row-level security enforces it per transaction. Better Auth and D1 still handle auth only; business data lives in Neon.

## What changed in this step

- **Neon branch** `step-05` created from the previous step's branch with any new migrations applied
- **Business schema** on Neon: tables carry `org_id`, and every query sets `app.tenant_id` per request
- **Hyperdrive config** for the branch: query caching off, one connection pooled across the Worker
- **D1 still holds auth data only** — no business tables migrated to D1
- **Tenant module** (`src/tenant/tenant.ts`) is the only code that reads `org_id` and sets the Neon `app.tenant_id` connector role

### 1NF → 2NF → 3NF Walkthrough

We normalize the denormalized `staging.flat_sales` table (kept intact for `compare_designs`) into five fully 3NF tables that are scoped by `org_id` so rows can never reference another company's data.

**1NF — Atomic Normal Form**
- **Rule:** Every column holds an atomic (indivisible) value; no repeating groups or comma‑separated lists in a single cell.
- **`staging.flat_sales`** has `extra_products` with comma‑separated values on some rows — violates 1NF if we were normalizing *that* table.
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

### Seed Helper Script

`scripts/seed-demo-data.ts` reads the signed‑in user’s `org_id` (from the D1 auth database or falls back to a demo org `'acme-corp'`) and inserts sample data into the five normalized tables. The script is idempotent — it re‑uses existing rows via `INSERT ... ON CONFLICT DO NOTHING` semantics and outputs a summary like:

```
Seeded 3 customers, 2 categories, 8 products, 4 orders, 9 order_items into org: acme-corp
```

Run: `npx ts-node scripts/seed-demo-data.ts`

After running the migrations (0006–0009) and the seed script, the database is populated with sample data that respects org‑scoped UNIQUE constraints and full 3NF decomposition.

## Micro-step checklist

(Micro‑step checklist unchanged — see previous section)

## Micro-step checklist

| Micro-step | Status | Notes |
|---|---|---|
| Copy step-04 code and rename Worker to `learn-mcp-step-05` | ✅ | Files copied, names updated in package.json, wrangler.jsonc, tsconfig.json |
| Update compatibility_date to 2026-12-15 (UTC) | ✅ | Set in wrangler.jsonc |
| Create fresh `.dev.vars` with new `BETTER_AUTH_SECRET` | ✅ | Generated secret: `9ae9b212794795f9c9977b8aa7f3178216400a9729f5e0d9f1fe3bca8c6f473f` |
| Create D1 auth database `learn-mcp-step-05-auth` | ✅ | Migration files copied; database name updated in wrangler.jsonc |
| Create Neon branch `step-05` from previous step's branch | ⏳ | Run: `npx neon branch create step-05 main` |
| Apply new SQL migrations on Neon `step-05` | ⏳ | Run migration files against the new branch |
| Set `DATABASE_URL` secret temporarily pointing to Neon `step-05` | ⏳ | Will be deleted once server moves to Hyperdrive |
| Add Hyperdrive config (query_caching: false) to `wrangler.jsonc` | ✅ | Added to wrangler.jsonc |
| Migrate server code to use Neon via `kysely` instead of Workers KV | ⏳ | Business tables in Neon, not KV |
| Ensure every business query sets `app.tenant_id` per request | ⏳ | Via tenant module helper |
| Verify tenant-isolation: tools never know which tier they use | ⏳ | Shared tables with RLS; cross-tenant tests to run |
| Add `build:widgets` script (for future UI steps) | ⏳ | Not needed until step 9 |
| Run `npm install` and confirm typecheck + tests pass | ⏳ | Next step |
| Deploy and test locally with `npm run dev` | ⏳ | Next step |
| Run cross-tenant isolation tests | ⏳ | Required from step 8 onward |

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

## Practice answers

Fill in after answering the ten questions in the step README without AI, then mark them:

Practice: [TBD]

## What was completed

- [ ] Code copied and step numbers updated
- [ ] compatibility_date updated to 2026-12-15
- [ ] `.dev.vars` generated with new `BETTER_AUTH_SECRET`
- [ ] D1 auth database name updated
- [ ] Neon branch created and migrations applied
- [ ] Hyperdrive config added (query_caching: false)
- [ ] Server code migrated to use Neon via kysely
- [ ] Tenant module re-checked on every request
- [ ] Cross-tenant isolation verified
- [ ] `npm test` and `npm run typecheck` pass
- [ ] Live `/mcp` URL deployed and working

## Client checks

| Check | Result |
|---|---|
| claude.ai: sign in and use a tool | _to do_ |
| Claude Desktop: same | _to do_ |
| ChatGPT (custom MCP server): sign in and use a tool | _to do_ |

Screenshots go in this folder as `claude.png` and `chatgpt.png`.

## Reflection

_Three lines in your own words: what I learned, what was hard and how I got past it, what I will learn next on my own._