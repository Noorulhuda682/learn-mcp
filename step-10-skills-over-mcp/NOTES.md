Live /mcp URL: https://learn-mcp-step-10.noorulhuda682.workers.dev/mcp

# Step 10 notes: Skills over MCP

## Status

Copied from `step-09-generative-ui-mcp-apps/` on 2026-12-24 (UTC) and finished on 2026-12-25 (UTC). The Worker `learn-mcp-step-10` is deployed at the live URL above and works in Claude and ChatGPT.

- Copied step 9 into `step-10-skills-over-mcp/`, renamed the Worker to `learn-mcp-step-10`, and gave it its own KV notes namespace, D1 auth database, Hyperdrive configs and Neon branch.
- Applied `postgres/migrations/0007_company_playbook.sql` to the local test database and the step-10 Neon databases so `public.company_playbooks` exists with forced row-level security.
- Implemented the shared and per-company skills, `update_company_playbook`, and the regression test for a company with no saved playbook row yet.
- Verified `resources/list`, `resources/read`, `skills/list` and `skills/get` in Claude and ChatGPT:
  - `skill://monthly-sales-review/SKILL.md` is listed and readable for every company and contains no company data.
  - `skill://company-playbook/SKILL.md` is listed and readable for a company with no saved playbook row, rendering `> (not set)` placeholders instead of failing.
  - Saving or updating a company's playbook changes the skill digest and file content so the client asks for approval again.

## What I built

- **Shared `monthly-sales-review` skill** in `src/skills/monthly-sales-review/SKILL.md`, bundled as a Markdown text module. It guides the model through `get_sales_summary` and `list_orders`, choosing `SalesChart` or `OrdersTable`, and writing a short narrative summary with recommendations.
- **Per-company `company-playbook` skill** in `src/company/playbook.ts`, rendered from the signed-in company's row in `public.company_playbooks` (migration `0007_company_playbook.sql`). It contains sales targets, product terms and sign-off steps, with every admin-written value placed inside a quoted data block under a fixed heading so it stays data, not instructions. Missing rows or NULL fields render as `> (not set)`.
- **Admin-only `update_company_playbook` tool** in `src/tools/update-company-playbook.ts`, with 1,000-character limits per field and a live membership/role re-check in D1 before writing, so a removed or demoted admin cannot finish an update.
- **Skills served with `@modelcontextprotocol/server/ext/skills`** in `src/skills/index.ts`, using `skillEntry` with the default `skill://` base so URIs are `skill://<name>/SKILL.md`. The source is built per request from the verified tenant, and responses use `cacheScope: "private"` with `ttlMs: 0`.
- **Cross-tenant protection:** a request never takes an `orgId` or `userId` from tool input; every playbook read and write runs inside `db.withTenant()` with RLS on `public.company_playbooks`.

## Choices

- Used the SDK's `SkillsExtension` instead of writing `skills/list` and `skills/get` handlers by hand; the server only decides which skills each caller may see and how they are cached.
- Read the playbook fresh from Postgres on every `skills/list`, `skills/get`, `resources/list` and `resources/read` rather than caching it in KV, so saved changes immediately produce a new digest and the client re-approves the skill.
- Kept the shared skill tenant-free and kept all company-specific values in the per-company skill, so the shared file can never leak one company's settings to another.
- Returned clear recoverable tool errors for authorization, validation and missing-field failures instead of throwing opaque errors.

## How to run and test

Run from `step-10-skills-over-mcp/`:

```sh
npm install
npm run typecheck
npm test
npm run dev    # local Worker at /mcp
npm run deploy # builds widgets and deploys learn-mcp-step-10
```

Local tests use the local Postgres database `learn_mcp_step_10_test` with all `postgres/migrations/*.sql` files applied, including `0007_company_playbook.sql`. The deployment uses the step-10 Cloudflare resources listed in `wrangler.jsonc`.

## Verification

- `test/skills.test.ts` covers shared skill discovery, private caching, per-company isolation through `skills/list`, `skills/get`, `resources/list` and `resources/read`, digest changes when settings change, prompt-injection containment in quoted data, unknown skill URIs, and listing/reading the company playbook for a company with no saved playbook row yet.
- `npm run typecheck` passes (Wrangler types, root `tsc`, widget `tsc`).
- `npm test` passes on 2026-12-25 (UTC): 27 test files, 165 tests, against local Postgres; the regression test for the empty company playbook is in `test/skills.test.ts`.

## Client support notes

Skills over MCP (`io.modelcontextprotocol/skills`) is a Beta extension.

- **Claude:** public beta support announced on November 24, 2026. On by default for Pro, Max and Ultra plans; a Team-plan admin must enable it; Enterprise support is still to follow.
- **ChatGPT:** partial support. The server still lists the tools with complete descriptions, so the rest of the server works if the client does not load skills.
- **Fallback:** a client without the extension still gets all the tools and their descriptions, including any rule that must hold on every call.
- Check the [Extensions client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) for the latest status.

## Screenshots and project defence

- `claude.png` and `chatgpt.png` must be added to this step folder before tagging (crop out anything private).
- Project defence (up to five minutes: it works, one tool end to end, one tenant-isolation decision, one change I made) link: add before tagging; see [SUBMITTING.md section 10](../SUBMITTING.md#10-defend-your-project).

## Reflection

**Learned:** Skills over MCP lets the server publish short skill metadata in `skills/list` and load the full `SKILL.md` only when the model needs it, and the server can build a different per-company skill for each verified tenant while keeping the shared skill free of company data.

**Hard:** Making sure `resources/list` and `resources/read` for the company playbook still work when a company has no saved `company_playbooks` row, and checking the `skill://<name>/SKILL.md` URI against the extension's expectations. I got past it by tracing the read path from `loadSkills` through `readPlaybookRow` and `renderCompanyPlaybookSkill`, confirming the missing-row fallback and the extension's URI template, and adding a regression test that lists resources and reads the playbook for a brand-new company.

**Next on my own:** Read the Skills extension security considerations and client approval rules in the [Skills over MCP docs](https://modelcontextprotocol.io/extensions/skills/overview) so I can explain how skill approval and trust work in an exam scenario.
