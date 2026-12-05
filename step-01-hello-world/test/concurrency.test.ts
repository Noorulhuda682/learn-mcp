import { describe, expect, it } from "vitest";
import { exports } from "cloudflare:workers";

// The MCP endpoint of the Worker under test, called through its own fetch handler.
const MCP_URL = "https://example.com/mcp";

// Every 2026-07-28 request carries its protocol version and client capabilities in _meta.
const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "concurrency-test", version: "0.0.1" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

// Sends one tools/call request for `greet` with the given name, through the Worker's fetch.
function callGreet(id: number, name: string): Promise<Response> {
  return exports.default.fetch(
    new Request(MCP_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "tools/call",
        "Mcp-Name": "greet",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name: "greet", arguments: { name }, _meta: META },
      }),
    }),
  );
}

describe("greet under concurrent requests", () => {
  it("returns each caller's own name when 20 requests run at the same time", async () => {
    // 20 different names, so a reply that mixes up two requests shows up as a wrong name.
    const names = Array.from({ length: 20 }, (_, i) => `Person${String(i).padStart(2, "0")}`);

    // Start all 20 requests before awaiting any of them, so they overlap in the Worker.
    const responses = await Promise.all(names.map((name, i) => callGreet(i + 1, name)));

    for (let i = 0; i < names.length; i++) {
      expect(responses[i].status).toBe(200);
      const body = (await responses[i].json()) as {
        id: number;
        result: {
          isError?: boolean;
          structuredContent: { greeting: string };
          content: { type: string; text: string }[];
        };
      };

      // The reply must match the request that produced it, by id and by name.
      expect(body.id).toBe(i + 1);
      expect(body.result.isError).toBeFalsy();
      expect(body.result.structuredContent.greeting).toBe(
        `Hello, ${names[i]}! It's good to meet you.`,
      );
      expect(body.result.content[0].text).toContain(names[i]);
    }
  });
});
