# Step 10 handover: Skills over MCP

Working directory: `step-10-skills-over-mcp/`
Last updated: 2026-12-25 (UTC)

> Keep secrets and local scratch values out of this file and out of git. Never write
> `.dev.vars` values, Worker secrets, connection strings, tokens, passwords or
> `.env.workers-ai` contents here. Record only names, ids and status.

## Stage progress

- [x] Stage 1: copy step 9 code, rename to `learn-mcp-step-10`, create step-10 resources (KV and D1), generate fresh git-ignored `.dev.vars`, create and migrate local test database. Verified: `npm install`, `npm run typecheck`, `npm test` (26 files, 155 tests) passed.
- [x] Hyperdrive configs `learn-mcp-step-10` and `learn-mcp-step-10-enterprise` created with caching disabled (`caching.disabled: true` verified), and their real ids added to `wrangler.jsonc`.
- [ ] Before deploy: apply `postgres/migrations/0007_company_playbook.sql` to the step-10 shared and enterprise Neon databases; set Worker secrets.
- [x] Stage 2: read the Skills over MCP extension docs and plan the shared and per-company skills.
- [x] Stage 3: write the `monthly-sales-review` skill (`src/skills/monthly-sales-review/SKILL.md`, bundled with a Markdown text-module rule).
- [x] Stage 4: serve skills with `@modelcontextprotocol/server/ext/skills` (`src/skills/index.ts`), using `skillEntry` and explicit `cacheScope: "private"`, `ttlMs: 0`.
- [x] Stage 5: add the per-company `company-playbook` skill, `0007_company_playbook.sql`, `src/company/playbook.ts`, and admin-only `update_company_playbook`, with quoted data, change-sensitive digests and cross-tenant tests.
- [x] Stage 6: shared skill and tool description review for procedures vs. per-call rules.
- [x] Tests verified on 2026-12-25 (UTC): `npm run typecheck` passed; `npm test` passed (27 files, 164 tests), including 9 skill tests in `test/skills.test.ts`.
- [ ] Stage 7: deploy and test in Claude and ChatGPT (and MCP Inspector where needed), record results in `NOTES.md`, add screenshots and project defence.

## Bindings and resources

| Resource | Name / binding | Value or status |
| --- | --- | --- |
| Worker | `learn-mcp-step-10` | Configured; not deployed |
| KV notes namespace | `learn_mcp_step_10_notes` | Created: `1b94f26fe9874efc92c3c38936c128d4` (`learn-mcp-step-10-notes`) |
| D1 auth database | `AUTH_DB` / `learn-mcp-step-10-auth` | Created: `90e0b0d2-4509-4985-a157-a7c97d74e0ad`; local and remote migrations applied |
| Workers AI | `AI` | Configured (`@cf/baai/bge-m3`) |
| Hyperdrive shared | `HYPERDRIVE` / `learn-mcp-step-10` | Created: `6726e36fd6fd47e2a71513336c060f1d`; caching disabled (`caching.disabled: true`) |
| Hyperdrive enterprise | `HYPERDRIVE_ENTERPRISE` / `learn-mcp-step-10-enterprise` | Created: `669a4f19892548f9908132ed1147a3b9`; caching disabled (`caching.disabled: true`) |
| Neon branch | `step-10` (from `step-09`) | Hyperdrive origins configured; verify Postgres migrations were applied to the step-10 shared and enterprise databases |
| Local test Postgres | `learn_mcp_step_10_test` | Created and migrated (`0001`, `0003`, `0004`, `0005`, `0006`, `0007_company_playbook`) |
| Local `.dev.vars` | Git-ignored | Fresh file created with a new `BETTER_AUTH_SECRET`; `DATABASE_URL` is still the placeholder |
| Worker secrets | `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` | Pending before deploy; set with `wrangler secret put` |

Live URL placeholder: `https://learn-mcp-step-10.noorulhuda682.workers.dev/mcp`

## Manual steps before deploy

1. Apply `0007_company_playbook.sql` (and confirm earlier migrations are present) on the Neon `step-10` shared branch and enterprise database. Neon CLI credentials on this machine are expired, so run this with owner connection strings from your shell (never commit them):
   ```sh
   DATABASE_URL='<step-10 shared owner URL>' \
   TENANT_DATABASE_URLS='<step-10 enterprise owner URL>' \
   npm run migrate
   ```
   The migration is safe to re-run: already-applied files are skipped via `public.schema_migrations`.
2. (Done) Hyperdrive configs `learn-mcp-step-10` and `learn-mcp-step-10-enterprise` are created with caching disabled and their ids are in `wrangler.jsonc`.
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
| Shared-tier tenant A | TBD (for example Acme) | admin | To create after deploy; use `update_company_playbook` to set a unique playbook marker |
| Shared-tier tenant B | TBD (for example Globex) | admin | To create after deploy; used for cross-tenant skill isolation checks |
| Member check | Tenant A | member (non-admin) | To create; must be refused `update_company_playbook` |
| Enterprise-tier check | TBD | admin | Optional; set `tier = 'enterprise'` in D1 `tenants` row |

Record only org names/ids and outcomes here; keep emails/passwords/session tokens out of git.
