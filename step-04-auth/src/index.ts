import { createMcpHandler, type StatelessMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created once when the Worker starts. The handler holds no request data:
// it calls the factory afresh for each request. The factory passes this handler's
// `notify` controls into the server, so a tool can announce a change to open
// subscriptions/listen streams. Do not export the handler as the default export;
// Wrangler treats a function default export as a class.
export const handler: StatelessMcpHandler = createMcpHandler(() => createServer(handler.notify));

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
