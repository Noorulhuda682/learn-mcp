# Step 01 notes: hello-world MCP server

**Live MCP URL:** `https://learn-mcp-step-01.noorulhuda682.workers.dev/mcp`

## What this server has

- Two tools, both read-only: `greet` (takes `name`) and `get_time` (takes an optional IANA `timezone`, default UTC).
- One endpoint, `/mcp`, served with `createMcpHandler` from `agents/mcp/server`.
- No sign-in yet. Auth arrives in step 04.

## Run it locally

From this folder, run:

```bash
npm install
npm run dev
```

`npm run dev` starts Wrangler on `http://localhost:8787`. The MCP endpoint is `http://localhost:8787/mcp`.

To check the tools, open the MCP Inspector against that URL. In a second terminal, run `npx @modelcontextprotocol/inspector`, then set the transport to Streamable HTTP and the URL to `http://localhost:8787/mcp`.

## Test it

```bash
npm run typecheck   # generates worker-configuration.d.ts, then type-checks with TypeScript 7
npm test            # runs the Vitest suite inside the Workers runtime
```

The test sends 20 `greet` calls at once, each with its own name, and checks that every reply carries the right name. It is the check that the server builds a fresh `McpServer` per request.

## Deploy it

```bash
npx wrangler login   # once per machine; opens a browser sign-in
npm run deploy       # wrangler deploy
```

The first deploy needs a `workers.dev` subdomain on your Cloudflare account. Choose it at the Workers onboarding page of the dashboard, then deploy again. Put the URL printed by the deploy at the top of this file.

## Notes on the code

- `src/index.ts` builds the handler once. The handler holds no request data, and it calls `createServer()` for each request.
- `src/server.ts` builds a new `McpServer` for each request and registers both tools.
- Each tool lives in `src/tools/`, with its Zod schemas, description and annotations together.
- The bootcamp `README.md` is not edited. Your notes go in this file.

## Reflection

- **What I learned:** `I leart writing a hello world mcp server and its connetion to claude and chatgpt`
- **What was hard, and how I got past it:** ` connecting cloudflare through claude cli was a bit tricky but I handled it through claude`
- **What I will learn next, on my own:** `I will learn how to build custom MCP tools, understand their input/output schemas, and connect them to real-world APIs to make my MCP server useful.`
