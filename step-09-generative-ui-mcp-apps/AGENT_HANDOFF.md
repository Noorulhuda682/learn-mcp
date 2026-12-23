# Agent Handoff — Step 09 (Stage 2: React widget pipeline + ui:// resource helper)

Date: 2026-12-23 (UTC)
Working directory: `step-09-generative-ui-mcp-apps/`

## Current state

- Copied `step-08-semantic-search-pgvector/` into `step-09-generative-ui-mcp-apps/` following `AGENTS.md`, "Copying a step".
- Copied 103 source/config files. Excluded `README.md`, `NOTES.md`, `AGENT_HANDOFF.md`, `claude.png`, `chatgpt.png`, `.dev.vars`, `.env.workers-ai`, `node_modules/`, `.wrangler/`, `dist/`, `.DS_Store` and generated `worker-configuration.d.ts`.
- Left `step-08-semantic-search-pgvector/`, `AGENTS.md`, root `README.md` and `step-09-generative-ui-mcp-apps/README.md` untouched.
- **Stage 2 complete:** React widget build pipeline, shared theme/safe-area helpers, a minimal smoke-test widget, the `ui://` resource registration helper, and offline verification tests. Full SalesChart/OrderForm widgets, tool-to-widget linkage and widget messaging are not built yet (later stages).
- No git commit or push was run.
- No deploy was run and no Cloudflare/Neon resources were created.

## Stage 2 decisions (2026-12-23 UTC)

### Dependencies

- Runtime added: `@modelcontextprotocol/ext-apps@2.2.0`, `react@19.3.1`, `react-dom@19.3.1`.
- Dev added: `vite@8.4.5`, `@vitejs/plugin-react@6.4.0`, `vite-plugin-singlefile@2.3.4`, `@types/react@19.3.4`, `@types/react-dom@19.3.0`.
- Peer compatibility confirmed with `npm ls`: `ext-apps` 2.2.0 peers are satisfied by `@modelcontextprotocol/server`/`client`/`core` 2.4.0, `zod` 4.6.7 and `react`/`react-dom` 19.3.1; `@vitejs/plugin-react` 6.4.0 and `vite-plugin-singlefile` 2.3.4 accept `vite` 8.4.5. `npm install` reports 0 vulnerabilities.
- Widgets use only standard `@modelcontextprotocol/ext-apps` v2 APIs (`useApp`, `useHostStyles`, `registerAppResource`, `RESOURCE_MIME_TYPE`, `applyHostStyleVariables`, `applyDocumentTheme`). No client-specific APIs (`window.openai`) or client-only behavior.

### Widget build pipeline

- Widget sources live under `widgets/`:
  - `widgets/shared/theme.ts`: `applySafeAreaInsets` sets `--mcp-safe-area-{top,right,bottom,left}` CSS variables; `useSafeAreaInsets(app)` applies the initial host context and listens to the standard `hostcontextchanged` event, handling partial updates.
  - `widgets/shared/base.css`: transparent background, host CSS token fallbacks (plain light/dark palette rather than `light-dark()`, avoiding Vite's lowered `--lightningcss-*` helper variables), safe-area padding and base typography.
  - `widgets/smoke-test.html` and `widgets/smoke-test/main.tsx`: minimal React smoke-test widget using `useApp`, `useHostStyles(app, app?.getHostContext())` and `useSafeAreaInsets(app)`.
  - `widgets/tsconfig.json` and `widgets/types.d.ts`: DOM/JSX typecheck config and CSS side-effect import declaration.
- `vite.config.ts`: `createWidgetConfig(entryFile)` configures React plus `viteSingleFile()`, `root: widgets`, `base: "./"`, output to `dist/widgets` (`emptyOutDir: false`). A default export supports `WIDGET_ENTRY=<name> npx vite build` for one-off builds.
- `scripts/build-widgets.ts`: discovers `widgets/*.html`, cleans `dist/widgets`, runs one Vite build per widget with `configFile: false`, and fails if any non-HTML sidecar is emitted or an HTML output is missing/empty.
- Decision: one Vite build per widget because `vite-plugin-singlefile` inlines a single-entry build; a multi-HTML build can emit shared chunks outside the HTML. This guarantees one self-contained HTML file per widget.
- Output verified: `dist/widgets/smoke-test.html` (~462 KB) has inline JS/CSS and no external script/link/asset references.
- `package.json` scripts:
  - `build:widgets`: `node scripts/build-widgets.ts` (replaced placeholder).
  - `deploy`: `npm run build:widgets && wrangler deploy`.
  - `predev` / `pretest`: run `npm run build:widgets`, so `npm run dev` and `npm test` work on a fresh clone.
  - `typecheck`: `wrangler types && tsc && npm run typecheck:widgets`.
  - `typecheck:widgets`: `tsc -p widgets/tsconfig.json`.

### Server-side UI resource helper

- `src/ui/resources.ts`:
  - `WIDGETS` registry maps each bundled widget to `name`, `description`, `uri` (`ui://widgets/<name>.html`) and `html` imported statically from `dist/widgets/<name>.html`.
  - `DENY_ALL_CSP` sets `connectDomains`, `resourceDomains`, `frameDomains` and `baseUriDomains` to `[]`, giving strict deny-by-default CSP.
  - `registerWidgetResource(server, widget)` uses standard `registerAppResource` with `RESOURCE_MIME_TYPE` (`text/html;profile=mcp-app`) and attaches `_meta.ui.csp = DENY_ALL_CSP` both to the resource listing config and the `resources/read` content item.
  - `registerUiResources(server)` registers all widgets; called from `createServer` in `src/server.ts`.
- Built HTML is imported as a text module from `dist/widgets/`. Wrangler and `@cloudflare/vitest-plugin` both include a default `Text` module rule for `**/*.html`, so no custom `rules` entry is needed (documented in `wrangler.jsonc`). `src/types/html.d.ts` declares `*.html` imports as strings for TypeScript.
- Widgets contain no company data, so the same resource is served to every authenticated caller.

### Tests

- `test/ui-resources.test.ts` (3 tests):
  - Verifies the built smoke-test HTML is self-contained: `<!doctype html>`, inline module script and style, no external `<script src>` / `<link href>`, and no external `url()` / module imports.
  - Verifies `resources/list` exposes `ui://widgets/smoke-test.html` with the expected name, `text/html;profile=mcp-app` MIME type and deny-all CSP `_meta`.
  - Verifies `resources/read` returns the expected URI, MIME type, exact `WIDGETS.smokeTest.html` content and deny-all CSP `_meta`.

## Step-number and resource renames (copy stage)

- `wrangler.jsonc`:
  - Worker name → `learn-mcp-step-09`.
  - KV binding → `learn_mcp_step_09_notes`; placeholder id `00000000000000000000000000000009`.
  - D1 database name → `learn-mcp-step-09-auth`; placeholder `database_id` `00000000-0000-0000-0000-000000000009`.
  - Hyperdrive placeholders: `HYPERDRIVE` → `00000000000000000000000000000019`, `HYPERDRIVE_ENTERPRISE` → `0000000000000000000000000000001a`.
  - `compatibility_date` → `2026-12-23` (UTC).
- `package.json` / `package-lock.json`:
  - Package name → `learn-mcp-step-09`; description → `Step 09: Generative UI with MCP Apps`.
  - Updated `wrangler` `4.171.0` → `4.177.0`, `@cloudflare/vitest-plugin` `1.10.3` → `1.13.2` (locking `workerd` `1.20261217.1` and `miniflare` `5.20261217.1`) so `compatibility_date` `2026-12-23` is supported; the previous `workerd 1.20261201.1` stopped at `2026-12-15`.
- `src/server.ts`: MCP server name → `learn-mcp-step-09`.
- KV binding rename in `src/notes/store.ts`, `src/company/settings.ts`, `test/errors.test.ts`, `test/tenancy/company-tools.test.ts`, `test/tenancy/isolation.test.ts`.
- `vitest.config.mts`: local test DB → `learn_mcp_step_09_test`.
- `.dev.vars.example`, `scripts/run-migrations.ts`, `TENANCY.md`: step-08 references refreshed for step-09.
- `worker-configuration.d.ts`: regenerated by `npm run typecheck` (not copied).

## Resources and local setup

| Resource | Value | Status |
|---|---|---|
| Worker name | `learn-mcp-step-09` | Configured |
| KV notes namespace | binding `learn_mcp_step_09_notes` / `00000000000000000000000000000009` | Placeholder; create new namespace |
| D1 auth database | `learn-mcp-step-09-auth` / `00000000-0000-0000-0000-000000000009` | Placeholder; create new database and apply migrations |
| Hyperdrive shared (`HYPERDRIVE`) | `00000000000000000000000000000019` | Placeholder; create fresh caching-disabled config |
| Hyperdrive enterprise (`HYPERDRIVE_ENTERPRISE`) | `0000000000000000000000000000001a` | Placeholder; create fresh caching-disabled config |
| Workers AI binding | `AI` | Configured |
| Local test Postgres DB | `learn_mcp_step_09_test` | Created and migrated (`0001`, `0003`, `0004`, `0005`, `0006`) |
| `.dev.vars` | Fresh git-ignored file with newly generated `BETTER_AUTH_SECRET` | Created (secret not displayed; mode 600) |

Planned `/mcp` URL: `https://learn-mcp-step-09.noorulhuda682.workers.dev/mcp`

## Verification (Stage 2)

Run from `step-09-generative-ui-mcp-apps/` on 2026-12-23 (UTC):

```sh
npm run build:widgets && npm run typecheck && npm test
```

- `npm run build:widgets`: passed — `Built dist/widgets/smoke-test.html` (~462 KB single-file HTML).
- `npm run typecheck`: passed — `wrangler types`, root `tsc`, and `tsc -p widgets/tsconfig.json`.
- `npm test`: **22 test files, 130 tests passed** (127 previous + 3 new in `test/ui-resources.test.ts`).
- `npm test` runs `pretest` (`npm run build:widgets`) automatically; build output stays in git-ignored `dist/`.
- `npm install` (copy stage): passed, 0 vulnerabilities.

## Manual Cloudflare/Neon steps before deploy

1. Create a new KV namespace and replace the placeholder id in `wrangler.jsonc`:

   ```sh
   npx wrangler kv namespace create learn-mcp-step-09-notes
   ```

2. Create a new D1 database, replace the placeholder `database_id` in `wrangler.jsonc`, then apply auth migrations:

   ```sh
   npx wrangler d1 create learn-mcp-step-09-auth
   npx wrangler d1 migrations apply learn-mcp-step-09-auth --local
   npx wrangler d1 migrations apply learn-mcp-step-09-auth --remote
   ```

3. Create Neon branch `step-09` from `step-08` (CLI or Neon Console) and run all Postgres migrations with the owner connection string(s):

   ```sh
   neon branches create --project-id "$NEON_PROJECT_ID" --name step-09 --parent step-08
   export NEON_STEP_09_DATABASE_URL="$(neon connection-string step-09 --project-id "$NEON_PROJECT_ID")"
   DATABASE_URL="$NEON_STEP_09_DATABASE_URL" \
   TENANT_DATABASE_URLS="$NEON_STEP_09_ENTERPRISE_DATABASE_URL" \
   npm run migrate
   ```

4. Create fresh step-09 Hyperdrive configs with query caching disabled, replace both placeholder ids, then regenerate types:

   ```sh
   npx wrangler hyperdrive create learn-mcp-step-09 \
     --connection-string "$NEON_STEP_09_DATABASE_URL" --caching-disabled
   npx wrangler hyperdrive create learn-mcp-step-09-enterprise \
     --connection-string "$NEON_STEP_09_ENTERPRISE_DATABASE_URL" --caching-disabled
   npm run typecheck
   ```

5. Add git-ignored `.env.workers-ai` with `WORKERS_AI_API_TOKEN` and `WORKERS_AI_ACCOUNT_ID` (never `CLOUDFLARE_API_TOKEN`) for real `npm run embed` / eval runs; optionally add `EMBED_ORG_IDS`.

6. Set fresh Worker secrets and deploy only when explicitly asked (deploy now runs `npm run build:widgets` first):

   ```sh
   npx wrangler secret put BETTER_AUTH_SECRET
   npx wrangler secret put BETTER_AUTH_URL
   # BETTER_AUTH_URL: https://learn-mcp-step-09.noorulhuda682.workers.dev
   ```

7. After deploying, verify `/mcp` in Claude and ChatGPT, update the live URL in `NOTES.md`, and tag/push in GitHub Desktop.
