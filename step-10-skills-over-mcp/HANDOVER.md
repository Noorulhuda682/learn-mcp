# Step 10 handover: Skills over MCP

Working directory: `step-10-skills-over-mcp/`
Last updated: 2026-12-24 (UTC)

> Keep secrets and local scratch values out of this file and out of git. Never write
> `.dev.vars` values, Worker secrets, connection strings, tokens, passwords or
> `.env.workers-ai` contents here. Record only names, ids and status.

## Stage progress

- [x] Stage 1: copy step 9 code, rename to `learn-mcp-step-10`, create step-10 resources (KV and D1), generate fresh git-ignored `.dev.vars`, create and migrate local test database. Verified: `npm install`, `npm run typecheck`, `npm test` (26 files, 155 tests) passed.
- [ ] Before deploy: create Neon `step-10` branch + run Postgres migrations; create caching-disabled Hyperdrive configs `learn-mcp-step-10` and `learn-mcp-step-10-enterprise`; replace both placeholder Hyperdrive ids in `wrangler.jsonc`.
- [ ] Stage 2: read the Skills over MCP extension docs and plan the shared and per-company skills.
- [ ] Stage 3: write the `monthly-sales-review` skill.
- [ ] Stage 4: serve the skill with `@modelcontextprotocol/server/ext/skills`.
- [ ] Stage 5: add the per-company `company-playbook` skill and admin-only `update_company_playbook`, with private cache scope, change-sensitive digests and isolation tests.
- [ ] Stage 6: refine tool descriptions vs. skill instructions.
- [ ] Stage 7: deploy and test in Claude and ChatGPT (and MCP Inspector where needed), record results in `NOTES.md`, add screenshots and project defence.

## Bindings and resources

| Resource | Name / binding | Value or status |
| --- | --- | --- |
| Worker | `learn-mcp-step-10` | Configured; not deployed |
| KV notes namespace | `learn_mcp_step_10_notes` | Created: `1b94f26fe9874efc92c3c38936c128d4` (`learn-mcp-step-10-notes`) |
| D1 auth database | `AUTH_DB` / `learn-mcp-step-10-auth` | Created: `90e0b0d2-4509-4985-a157-a7c97d74e0ad`; local and remote migrations applied |
| Workers AI | `AI` | Configured (`@cf/baai/bge-m3`) |
| Hyperdrive shared | `HYPERDRIVE` / `learn-mcp-step-10` | Placeholder `00000000000000000000000000000010`; needs real id |
| Hyperdrive enterprise | `HYPERDRIVE_ENTERPRISE` / `learn-mcp-step-10-enterprise` | Placeholder `00000000000000000000000000000011`; needs real id |
| Neon branch | `step-10` (from `step-09`) | Pending; Neon CLI login also expired, so do in Neon Console |
| Local test Postgres | `learn_mcp_step_10_test` | Created and migrated (`0001`, `0003`, `0004`, `0005`, `0006`) |
| Local `.dev.vars` | Git-ignored | Fresh file created with a new `BETTER_AUTH_SECRET`; `DATABASE_URL` is still the placeholder |
| Worker secrets | `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` | Pending before deploy; set with `wrangler secret put` |

Live URL placeholder: `https://learn-mcp-step-10.noorulhuda682.workers.dev/mcp`

## Manual steps before deploy

1. In the Neon Console, create branch `step-10` from `step-09` (and the enterprise database branch/config if the enterprise tenant is still tested). Run `npm run migrate` with owner connection strings from your shell (never commit them):
   ```sh
   DATABASE_URL='<step-10 shared owner URL>' \
   TENANT_DATABASE_URLS='<step-10 enterprise owner URL>' \
   npm run migrate
   ```
2. Create both Hyperdrive configs with query caching disabled, using the step-10 owner URLs, then replace the two placeholder ids in `wrangler.jsonc`:
   ```sh
   npx wrangler hyperdrive create learn-mcp-step-10 --connection-string '<step-10 shared URL>' --caching-disabled
   npx wrangler hyperdrive create learn-mcp-step-10-enterprise --connection-string '<step-10 enterprise URL>' --caching-disabled
   ```
3. Set Worker secrets (fresh secret, never reuse step-09's):
   ```sh
   npx wrangler secret put BETTER_AUTH_SECRET
   npx wrangler secret put BETTER_AUTH_URL   # https://learn-mcp-step-10.noorulhuda682.workers.dev
   ```
4. Optionally add a git-ignored `.env.workers-ai` with `WORKERS_AI_API_TOKEN` and `WORKERS_AI_ACCOUNT_ID` for real embedding/eval runs (never `CLOUDFLARE_API_TOKEN`).
5. Run `npm run typecheck` and `npm test`; deploy only when you explicitly decide to.

## Test orgs and users

Sign-in users and companies are stored in the new D1 database `learn-mcp-step-10-auth`, separate from earlier steps. Do not reuse step-09 sessions.

| Purpose | Company / org | Role | Status |
| --- | --- | --- | --- |
| Shared-tier tenant A | TBD (for example Acme) | admin | To create after deploy |
| Shared-tier tenant B | TBD (for example Globex) | admin | To create after deploy; used for cross-tenant skill isolation checks |
| Member check | Tenant A | member (non-admin) | To create; must be refused `update_company_playbook` |
| Enterprise-tier check | TBD | admin | Optional; set `tier = 'enterprise'` in D1 `tenants` row |

Record only org names/ids and outcomes here; keep emails/passwords/session tokens out of git.
