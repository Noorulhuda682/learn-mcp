Live /mcp URL: https://learn-mcp-step-10.noorulhuda682.workers.dev/mcp

# Step 10 notes: Skills over MCP

## Status

Copied from `step-09-generative-ui-mcp-apps/` on 2026-12-24 (UTC).

- Stage 1 complete: copied step 9 code into `step-10-skills-over-mcp/`, renamed to `learn-mcp-step-10`, created its own KV namespace and D1 auth database, and applied D1 migrations locally and remotely.
- Verified on 2026-12-24 (UTC): `npm install` (0 vulnerabilities), `npm run typecheck` passed, `npm test` passed (26 test files, 155 tests) against local Postgres `learn_mcp_step_10_test`.
- Pending before deploy: create the Neon `step-10` branch and Postgres migrations, create the two caching-disabled Hyperdrive configs and replace the placeholder ids in `wrangler.jsonc`, set Worker secrets, and run `npm run deploy`.
- Next: write and serve the shared `monthly-sales-review` skill and the per-company `company-playbook` skill.

## Client support notes

Skills over MCP (`io.modelcontextprotocol/skills`) is a Beta extension.

- **Claude:** Anthropic announced public beta support in Claude and Claude Code on November 24, 2026. On by default for Pro, Max and Ultra plans; a Team-plan admin must enable it; Enterprise support is still to follow.
- **ChatGPT:** partial support.
- **Fallback:** a client without the extension should still get all the tools and their descriptions; record what worked and what didn't when testing.
- Check the [Extensions client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) for the latest status.

## Screenshots and project defence

- `claude.png`: to capture after deploy (monthly-sales-review skill and/or company playbook in Claude, or a note on client support if unavailable).
- `chatgpt.png`: to capture after deploy (same for ChatGPT).
- Project defence (up to five minutes: it works, one tool end to end, one tenant-isolation decision, one change I made) — link placeholder: TBD.

## Reflection

- **Learned:** TBD
- **Hard:** TBD
- **Next on my own:** TBD
