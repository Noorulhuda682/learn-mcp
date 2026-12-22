# Tenancy decision record: Stockroom's multi-tenant MCP server

This record explains how this server isolates companies (tenants), which
isolation model it uses for each kind of customer, where the tenant context
comes from, and how the cross-tenant tests prove the boundaries hold.

## Decision

Use **shared tables with forced row-level security (RLS)** for most companies
(Stockroom's shared plan), and a **dedicated Neon database behind its own
Hyperdrive binding** for an enterprise tier.

Both tiers run through the same Worker and the same tool code:

- Every request resolves `{ orgId, userId, role, tier }` once from the verified
  access token in `src/tenant/tenant.ts`.
- `src/tenant/router.ts` picks `env.HYPERDRIVE` for `shared` companies and
  `env.HYPERDRIVE_ENTERPRISE` for `enterprise` companies. No tool or resource
  knows which tier it is running on.
- Every database query runs inside `db.withTenant(tenant, ...)`, which opens a
  transaction and calls `set_config('app.tenant_id', $1, true)` for that
  transaction only. All business tables (`categories`, `customers`, `products`,
  `orders`, `order_items`, and `company_settings`) have RLS enabled and forced,
  with `USING` and `WITH CHECK` bound to `current_setting('app.tenant_id', true)`.
- The connector role is `NOBYPASSRLS` and neither role has `TRUNCATE`.

### Comparing the three isolation models

| Model | Isolation | Cost | Migrations | Noisy neighbours | Backups / compliance |
| --- | --- | --- | --- | --- | --- |
| **Shared schema + RLS** (pool) | Good when every query is tenant-scoped and RLS is forced; one missed policy affects everyone | Lowest: one database and one set of connection pools | One migration run; no per-tenant drift | One company can consume shared CPU/IO; use per-company limits, then dedicated tier | One backup covers all tenants; restore affects everyone; good for most SMB customers |
| **Schema per tenant** (bridge) | Better separation in one database, but one connection still serves many schemas and policies must cover every schema | Medium: more schema objects and migration steps, same database cost | Must loop migrations over every schema | Still shares one database instance | One database backup, but per-schema restore is manual or custom |
| **Database / Neon project per tenant** (silo) | Strongest: a tenant cannot read another tenant's tables even if a query forgets a filter | Highest: one database (or project/branch), one Hyperdrive config and one connection pool per tenant | Must run the same numbered migrations on every tenant database; automate it | Isolated CPU/IO and can be scaled independently | Per-tenant backups, restore and residency; fits compliance or large-customer requirements |

### Decision by customer

- **Shared plan (default):** shared schema + forced RLS. Lowest cost and fastest
  onboarding for many small distributors. The server still re-checks membership
  and role on every request, and all tenant-scoped keys and caches carry the
  company.
- **Enterprise (large retailer / compliance):** dedicated Neon database and its
  own Hyperdrive config. The company is recorded in D1's `tenants` table with
  `tier = 'enterprise'` and `database_binding = 'HYPERDRIVE_ENTERPRISE'`; a
  company with no row defaults to shared. The enterprise database receives the
  same `postgres/migrations/` files as the shared database.

This gives one deployment, no per-customer code forks, and an upgrade path
from shared to dedicated when a customer needs it or one tenant becomes noisy.

## Every place the server touches company data

| Place | How it gets the tenant context |
| --- | --- |
| All MCP tools (`list_orders`, `get_sales_summary`, `create_order`, `describe_schema`, `get_company_settings`, `update_company_settings`, etc.) | Each tool receives the request's `Tenant` from `resolveTenant()`. No tool input accepts `orgId`, `org_id`, `companyId`, `organizationId`, `userId` or `user_id`. |
| Business tables and `company_settings` in Neon | `db.withTenant()` sets `app.tenant_id` per transaction through the router; forced RLS filters reads and checks writes. |
| Notes in Workers KV | Keys are built only with `noteKey()` / `tenantKey()` as `org:<orgId>:user:<userId>:note:<noteId>`; list prefixes are scoped to the same company and user. |
| Settings cache in Workers KV | `tenantKey(tenant, "settings")` produces `org:<orgId>:settings`, TTL 300 seconds; an update clears that company's key only. |
| Note resource URIs (`note://<id>`) | `resources/list` and `resources/read` use the request tenant; another company's note ID returns `-32602` (not found), never contents. |
| Prompts (`summarize_notes`) | The prompt reads no notes itself; it tells the model to call the tenant-scoped tools/resources, which carry the verified tenant. |
| Auth database (D1): membership and company directory | `resolveTenant()` reads the caller's current role from `member` for the token's `orgId` on every request. `list_my_companies` filters by the token's `userId`; `list_company_members` scopes by `tenant.orgId`. |
| Invitations and removal | Tools write through Better Auth's database adapter inside the request tenant context, after re-checking the caller's current admin role from D1. The caller cannot name another company. |
| Logs | Error logs start with `org:<orgId>:` (built from the tenant) so `wrangler tail` output can be filtered per company. |
| Background work helpers | `tenantObjectName(tenant)` gives Durable Object names, and `tenantEnvelope(tenant, requestId)` builds `{ orgId, userId, requestId }` for queues, Workflows, tasks and events; handlers must re-check membership/role before acting. |

## Company settings, members and invitations

- `get_company_settings` reads Neon through the router and caches the result
  under `org:<orgId>:settings`.
- `update_company_settings` is admin-only, re-checks the current role from D1
  before writing, writes `public.company_settings` under RLS, and deletes the
  company's KV cache entry.
- `invite_member` and `remove_member` are admin-only and use Better Auth's
  organization data model (`invitation`, `member`) through the database
  adapter, because Better Auth's organization HTTP endpoints expect a
  signed-in browser session rather than the connector's OAuth token. The tools
  verify the caller's current admin role themselves and scope every lookup to
  `tenant.orgId`.
- `list_my_companies` lists the user's memberships and marks the active company.
  It does not switch companies, and no `switch_company` tool exists: the company
  is chosen when the user connects, and changing it means reconnecting and
  picking another company.

### Invitation email limit

The server sends no email. An admin who calls `invite_member` receives an
`acceptUrl` (`/accept-invitation?id=...`) to share out of band. Acceptance is
allowed only on the server's signed-in page when:

- the user is signed in with a browser session (the connector's OAuth token
  cannot accept an invitation),
- the account's `emailVerified` is true, and
- the account email matches the invitation email (case-insensitive).

A local deployment has no email sender configured, so accounts created with
email/password remain unverified until an operator verifies them (the tests set
`emailVerified = 1` in D1 to simulate a verified account). In production, wire
email verification or company SSO before relying on invitations for real staff.

## Operational notes

1. **D1 auth migrations.** Auth schema changes, including the `tenants` routing
   table (`migrations/0003_tenants.sql`), stay in `migrations/` and are applied
   with Wrangler:

   ```bash
   npx wrangler d1 migrations apply <auth-database-name> --local
   npx wrangler d1 migrations apply <auth-database-name> --remote
   ```

2. **Postgres migrations on every tenant database.** Business schema, forced RLS,
   `company_settings`, pgvector semantic search tables and the HNSW index live in
   `postgres/migrations/` (`0001_business_schema.sql`, `0003_rls_policies.sql`,
   `0004_company_settings.sql`, `0005_semantic_search.sql`,
   `0006_semantic_search_hnsw.sql`). Apply pending files to the shared database
   and every dedicated database in one run:

   ```bash
   DATABASE_URL='postgres://owner:...@shared-host/db' \
   TENANT_DATABASE_URLS='postgres://owner:...@enterprise-host/db' \
   npm run migrate
   ```

   The script records applied versions in `public.schema_migrations` per
   database and is safe to re-run. Connection strings stay out of the repo.

3. **Hyperdrive.** Both configs must have query caching disabled. The shared
   binding is `HYPERDRIVE`. Create a separate Hyperdrive config for each
   enterprise database (for example `learn-mcp-step-08-enterprise`) and replace
   the placeholder `HYPERDRIVE_ENTERPRISE` id in `wrangler.jsonc` before
   deploying. Locally, `vitest.config.mts` supplies a local connection string
   for both bindings.

4. **Provisioning an enterprise tenant.** Create the dedicated Neon database or
   branch, run `npm run migrate` against it, create its Hyperdrive config, and
   record the company's routing row in D1:

   ```sql
   INSERT INTO tenants (org_id, tier, database_binding)
   VALUES ('<orgId>', 'enterprise', 'HYPERDRIVE_ENTERPRISE');
   ```

   Companies without a row stay on the shared tier.

5. **Isolated connections.** The tenant router creates a fresh pool lazily per
   request and lets the Workers runtime close sockets. It deliberately does not
   call `pool.end()`, because `pg-cloudflare` can surface a rejected socket
   read (`This socket has been closed.`) as an unhandled rejection.

6. **HNSW index on the shared table.** `idx_policy_passages_embedding_hnsw`
   covers every company's passages in the shared database, and pgvector applies
   the `org_id`/RLS filter after scanning index candidates. To keep that safe
   on a large shared table, `searchPolicyPassages()` sets
   `hnsw.iterative_scan = strict_order` inside the tenant transaction, so the
   scan keeps fetching until it has enough of this company's rows, and
   PostgreSQL still chooses the exact `(org_id, document_id, line)` primary-key
   scan when a company has only a few passages. Enterprise companies have their
   own database and therefore their own index. `products.description_embedding`
   has no HNSW index yet because `find_products`' hybrid full-text OR query
   cannot use one and company catalogues are small.

## Cross-tenant test results

Run with `npm test` from `step-08-semantic-search-pgvector/`.

Latest verified run: **21 test files, 127 tests passed** (the 101 existing tests
plus 13 embedding, policy-splitting and seed tests in `test/embeddings/`, 8
semantic-search isolation, abstention and hybrid-SKU tests in `test/search/`, and 5
admin-only policy write/authorization/isolation tests in `test/policies/`), exit
code 0. `npm run typecheck` (`wrangler types && tsc`) also passes.

The new suite uses a shared-tier company and an enterprise-tier company:

- `test/tenancy/helpers.test.ts`: `tenantKey`, `noteKey`,
  `tenantObjectName`, `tenantEnvelope`, tier-to-binding selection, missing
  binding errors, and a router test where `HYPERDRIVE` is deliberately
  unreachable while `HYPERDRIVE_ENTERPRISE` works, proving enterprise tenants
  are routed to the dedicated binding.
- `test/tenancy/isolation.test.ts`: orders, order-ID lookups, sales summaries,
  cross-company writes, notes, `note://` resource URIs, KV keys, WHERE-less
  queries under forced RLS, explicit cross-company `WHERE` filters, a tool call
  with extra `orgId`/`companyId`/`userId` arguments, a token claiming a company
  the user does not belong to, and access after removal on both tiers. All pass
  by refusing or hiding the other company's data.
- `test/tenancy/company-tools.test.ts`: `list_my_companies`, settings defaults,
  KV cache hits and clearing on update, separate settings/cache keys across
  tiers, member and demoted-admin 403 responses, admin-only invitation, verified
  matching-email acceptance, duplicate invitation refusal, self-removal and
  last-admin protections, and immediate refusal after removal.

Local note: both local Hyperdrive bindings point at the same local Postgres test
database because a local Hyperdrive has no remote Neon connection. The RLS tests
therefore exercise the real policies, while the router test proves the enterprise
binding is selected; in deployment the enterprise binding points at that
customer's own Neon database. The local database migration run applied
`0001_business_schema`, `0003_rls_policies`, `0004_company_settings`,
`0005_semantic_search` and `0006_semantic_search_hnsw`.
