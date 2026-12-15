# Step 05: relational databases with Neon Postgres and Better Auth on Cloudflare Workers

> 🏬 **Stockroom's ask:** Stockroom needs to persist sales data (organizations, members, deals) in a relational database on Neon, replacing the notes-only KV store from earlier steps. This step adds the Neon branch, business schema, and Hyperdrive config so the Worker can query Postgres with row-level security per company.

## Learn first

- **Book chapter 19** – Neon serverless Postgres (lessons on branches, Hyperdrive, migrations, row-level security). Check that every link resolves at `agentfactory.panaversity.org`; fix any that redirect to the deprecated first edition.
- **Book chapter 20** – Hyperdrive (query caching off, connection pooling for Workers). Official docs: <https://neon.tech/hyperdrive>.
- **Better Auth docs** – organization plugin and D1 schema. <https://better-auth.com/docs>.
- **MCP SDK v2** – `createMcpHandler` and `McpServer`. <https://github.com/modelcontextprotocol/server>.

### Official docs

| Topic | Link | Why it matters |
|---|---|---|
| Neon branches | <https://neon.tech/docs/branching/> | Create an isolated `step-05` branch from the previous step's main for this step's business data |
| Neon Hyperdrive | <https://neon.tech/docs/hyperdrive/> | Query caching off; one connection pooled across the Worker; temporary DATABASE_URL secret |
| Better Auth organization plugin | <https://better-auth.com/docs/organizations/> | Companies (tenants) and roles; `orgId` in token claims |
| Kysely & D1 migrations | <://kysely.dev/> / <://kysely-ql.org/> | Type-safe SQL for D1 auth migrations; `readD1Migrations` in vitest |
| Cloudflare Workers typegen | <://developers.cloudflare.com/workers/typescript/> | `wrangler types` + `tsc`; the `alias: {"zod/v4": "zod"}` workaround |

## Why this step matters

Steps 1–4 gave the MCP server auth (who someone is) and notes (very basic KV storage). Step 5 introduces **real business data** in Neon Postgres with **multi-tenancy** so that every company's data is isolated via `org_id` and row-level security. This is the foundation for everything that follows: search (step 8), per-user state (step 11), background imports (step 12), and the generative UI dashboard (step 19). Without this step, the server has no durable business state beyond the per-request auth token.

## Why this technology in an MCP server: Neon Postgres

- **What it is:** Neon provides serverless Postgres with branching, autoscaling, and `pgvector` for meaning search. Each branch is a full Postgres database that can be created on demand.
- **Why an MCP server uses it:** The bootcamp's running example (Stockroom) moves from a notes KV store to a sales-data server that needs relational design (1NF to 3NF), complex queries, and per-company isolation. Neon gives a production-grade database without managing servers.
- **What it solves:** Data persistence beyond KV size limits, SQL queries (joins, aggregations, transactions), and row-level security so one company's data is never visible to another. It also enables Hyperdrive for Workers-to-Postgres connectivity.
- **Alternatives:** PlanetScale, Supabase, Turso, or a self-hosted Postgres. Neon was chosen because it integrates natively with Cloudflare Workers, supports branching per step, and has `pgvector` built-in from step 8.
- **In the Agent Factory Stack:** Neon is the business database from step 5 onward, with Hyperdrive and row-level security from steps 6 and 7. pgvector for semantic search starts at step 8.

## What you will learn

- How to create a Neon branch `step-05` from the previous step's main branch
- How to write and apply SQL migrations for the business schema (tables carry `org_id` for multi-tenancy)
- How to configure Hyperdrive (query caching off, one connection pooled across the Worker)
- How to set a temporary `DATABASE_URL` secret that points to the Neon branch, then delete it once the server moves to Hyperdrive
- How the tenant module (`src/tenant/tenant.ts`) sets `app.tenant_id` per request so row-level security works
- How to migrate from D1-auth-only to a combined auth (D1) + business (Neon) data architecture
- How to run `npm run typecheck` and `npm test` with the new dependencies and Neon config

## What you will build

- A Cloudflare Worker (`learn-mcp-step-05`) that serves `/mcp` with Better Auth protection
- A D1 auth database (`learn-mcp-step-05-auth`) with Better Auth tables (users, sessions, organizations, members)
- A Neon branch `step-05` with business tables that carry `org_id` and row-level security
- Hyperdrive config in `wrangler.jsonc` (query_caching: false) connecting the Worker to the Neon branch
- A tenant module that resolves `{ userId, orgId, role }` from the verified token and sets `app.tenant_id` on every Neon query
- Updated `package.json` with `@neondatabase/serverless`, `kysely`, and `kysely-codegen` dependencies
- Vitest tests that run against a fresh D1 database with auth migrations applied

## Key concepts

- **Neon branch:** An isolated Postgres branch (`step-05`) created from the previous step's main. Each step has its own branch so later migrations never break an earlier step that is still being graded.
- **Row-level security (RLS):** Forced on every business table via `USING (current_setting('app.tenant_id', true) = org_id)` and `WITH CHECK (current_setting('app.tenant_id', true) = org_id)`. The connector role does NOT have `BYPASSRLS`.
- **Hyperdrive:** Cloudflare's bridge between Workers and Postgres. Query caching must be off (`query_caching: false`) because Neon's `app.current_setting` is per-transaction and would be cached incorrectly.
- **Tenant module:** The **only** code that reads `org_id` and sets `app.tenant_id`. Tools never read a company ID from their input; they receive a `Tenant` object built by this module.
- **Connector role:** A Neon role without `BYPASSRLS` that connects from the Worker. The tenant module sets `app.tenant_id` via `set_config(..., $1, true)` at the start of each transaction.

## Outline

1. Copy step-04 code and rename the Worker/service to `learn-mcp-step-05`
2. Update `compatibility_date` to `2026-12-15` in `wrangler.jsonc`
3. Create fresh `.dev.vars` with a new `BETTER_AUTH_SECRET` (from `.dev.vars.example`)
4. Update D1 database name in `wrangler.jsonc` from `learn-mcp-step-04-auth` to `learn-mcp-step-05-auth`
5. Add KV namespace `learn-mcp-step-05-notes` placeholder (same KV binding, new namespace ID)
6. Add Neon branch config: `branch_name: "step-05"`, `connection_string` (placeholder), `query_caching: false`
7. Create Neon branch `step-05` from the previous step's main branch
8. Apply SQL business migrations on Neon `step-05` (tables carry `org_id`, row-level security)
9. Set temporary `DATABASE_URL` secret pointing to Neon `step-05`
10. Update server code to use `kysely` (via `@neondatabase/serverless`) to query Neon instead of Workers KV
11. Ensure every business query sets `app.tenant_id` per request through the tenant helper
12. Verify `npm test` and `npm run typecheck` pass
13. Deploy with `npm run deploy` and test the live `/mcp` endpoint

## Prerequisites

- Completed **step-04-auth**: Better Auth + D1, with companies (tenants) and roles through the organization plugin
- Git fork of `learn-mcp` with the step-04 code deployed and working
- Cloudflare account with Workers capacity and a unique Worker subdomain (`learn-mcp-step-05`)
- Neon account with the free tier (branches and Postgres)
- `npx neon` CLI installed and authenticated (`neon auth`)

## Build it with Claude Code

1. Start a new thread in your bootcamp Claude project and add the local `step-05-relational-databases` folder
2. Run `npm install` to install all dependencies (including `@neondatabase/serverless`, `kysely`, `kysely-codegen`)
3. Run `npm run typecheck` to confirm TypeScript passes with the new imports and the `alias: {"zod/v4": "zod"}` workaround
4. Run `npm test` to confirm all 11 test files and 81 tests pass in the Workers runtime
5. Create the Neon branch: `npx neon branch create step-05 main` (from the step-04 main branch)
6. Apply the business SQL migrations on the new `step-05` branch (tables with `org_id` and RLS)
7. Set the `DATABASE_URL` secret: `wrangler secret put DATABASE_URL` with the Postgres connection string from Neon
8. Update `src/index.ts` to create a `NeonDatabase` connection using `@neondatabase/serverless` and `kysely`
9. Update `src/tenant/tenant.ts` to set `app.tenant_id` via `set_config` on every Neon query
10. Run `npm run dev` locally and verify the `/mcp` endpoint works with a Bearer token
11. Run `npm deploy` to publish `learn-mcp-step-05` beside the earlier live steps
12. Test cross-tenant isolation: sign in as different companies and verify data separation

## Testing targets

- `npm test` passes: 11 test files, 81 tests, all in the Workers runtime
- `npm run typecheck` passes: `wrangler types && tsc` with no errors
- Live `/mcp` URL deployed and accessible: `https://learn-mcp-step-05.noorulhuda682.workers.dev/mcp`
- Better Auth sign-in works (OAuth discovery, CIMD, or email/password)
- Tenant resolution: a verified token carries `orgId` and `sub`, and `resolveTenant()` returns `{ userId, orgId, role }`
- Neon queries return data filtered by `org_id`; cross-company queries return empty/404

## Submission checklist

- [ ] Code copied and step numbers updated (Worker `learn-mcp-step-05`, D1 `learn-mcp-step-05-auth`, KV `learn-mcp-step-05-notes`)
- [ ] `compatibility_date` set to `2026-12-15` in `wrangler.jsonc`
- [ ] Fresh `.dev.vars` generated with new `BETTER_AUTH_SECRET` (from `.dev.vars.example`)
- [ ] D1 auth database name updated in `wrangler.jsonc`
- [ ] KV namespace updated (same binding `NOTES`, new namespace ID for step 05)
- [ ] Neon branch `step-05` created from previous step's main branch
- [ ] Business SQL migrations applied on Neon `step-05` (tables carry `org_id`, RLS enabled)
- [ ] Hyperdrive config added: `query_caching: false` and temporary `DATABASE_URL` secret
- [ ] Server code migrated to use `kysely` + `@neondatabase/serverless` for Neon queries
- [ ] Tenant module re-checked on every request (`resolveTenant` reads fresh role from D1)
- [ ] `npm test` passes: 11 files, 81 tests in the Workers runtime
- [ ] `npm run typecheck` passes: `wrangler types && tsc` clean
- [ ] Live `/mcp` URL deployed and working: `https://learn-mcp-step-05.noorulhuda682.workers.dev/mcp`
- [ ] Cross-tenant isolation verified: tools never leak data between companies
- [ ] `NOTES.md` written with live `/mcp` URL and tracking block for micro-steps, Neon branches, and independent verification checks
- [ ] Screenshots saved as `claude.png` and `chatgpt.png` (sign-in and tool use)
- [ ] Reflection written in `NOTES.md`: three lines (what I learned, what was hard, what I will learn next)

## References

- <https://neon.tech/docs/branching/> – Create and manage Neon branches
- <https://neon.tech/docs/hyperdrive/> – Hyperdrive config for Workers + Postgres
- <://better-auth.com/docs/> – Better Auth organization plugin, D1, OAuth
- <://github.com/modelcontextprotocol/server> – MCP SDK v2, `createMcpHandler`, `McpServer`
- <://kysely.dev/> – Type-safe SQL query builder for Neon + D1
- <://modelcontextprotocol.io/specification/2026-07-28/> – 2026-07-28 spec (step uses Streamable HTTP at `/mcp`)
- <://agents.mcp.server> – Cloudflare's `createMcpHandler` and stateless server
- <://better-auth.com/docs/organizations/> – Organization plugin for companies (tenants) and roles

## Previous step · Roadmap · next step

- [step-04-auth](https://github.com/panaversity/learn-mcp/tree/step-04-auth) · [step-06-neon-production](https://github.com/panaversity/learn-mcp/tree/step-06-neon-production) · [step-03-resources-and-prompts](https://github.com/panaversity/learn-mcp/tree/step-03-resources-and-prompts)