import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created once when the Worker starts. The handler holds no request data:
// it calls createServer() afresh for each request. Do not export the handler
// itself as the default export; Wrangler treats a function default export as a class.
const handler = createMcpHandler(createServer);

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    // Only /mcp is served. Anything else gets a plain 404.
    const url = new URL(request.url);
    if (url.pathname !== "/mcp") {
      return new Response("Not found. The MCP endpoint is /mcp.", { status: 404 });
    }
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
