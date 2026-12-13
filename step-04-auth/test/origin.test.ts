import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { allowedOrigins, originAllowed } from "../src/auth/origin";
import { currentUser } from "./helpers";

// The Worker under test runs with BETTER_AUTH_URL=https://example.com (vitest.config.mts).
const MCP_URL = "https://example.com/mcp";
const EXAMPLE = "https://example.com";

function mcpRequest(init: { method?: string; origin?: string; token?: string; preflightHeaders?: string }): Request {
  const headers: Record<string, string> = {};
  if (init.origin !== undefined) headers.Origin = init.origin;
  if (init.token !== undefined) headers.Authorization = `Bearer ${init.token}`;
  if (init.preflightHeaders) {
    headers["Access-Control-Request-Method"] = "POST";
    headers["Access-Control-Request-Headers"] = init.preflightHeaders;
  }
  if ((init.method ?? "POST") === "POST") {
    headers["Content-Type"] = "application/json";
    headers.Accept = "application/json, text/event-stream";
    headers["MCP-Protocol-Version"] = "2026-07-28";
    headers["Mcp-Method"] = "tools/list";
  }
  return new Request(MCP_URL, {
    method: init.method ?? "POST",
    headers,
    body:
      (init.method ?? "POST") === "POST"
        ? JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/list",
            params: {
              _meta: {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientInfo": { name: "origin-test", version: "0.0.1" },
                "io.modelcontextprotocol/clientCapabilities": {},
              },
            },
          })
        : undefined,
  });
}

describe("which origins are allowed", () => {
  const env = { BETTER_AUTH_URL: "https://example.com" };

  it("allows the server's own origin, in any of its spellings", () => {
    expect(allowedOrigins(env)).toEqual([EXAMPLE]);
    for (const origin of ["https://example.com", "https://example.com:443"]) {
      expect(originAllowed(new Request(MCP_URL, { headers: { Origin: origin } }), env)).toBe(true);
    }
  });

  it("allows a request with no Origin, because it is not a browser", () => {
    expect(originAllowed(new Request(MCP_URL), env)).toBe(true);
  });

  it("refuses another site, a lookalike host but allows opaque origin for desktop clients", () => {
    // "null" origin is allowed for Electron/desktop clients (e.g. Claude Desktop)
    expect(originAllowed(new Request(MCP_URL, { headers: { Origin: "null" } }), env)).toBe(true);
    for (const origin of ["https://evil.example", "https://example.com.evil.example", "http://example.com"]) {
      expect(originAllowed(new Request(MCP_URL, { headers: { Origin: origin } }), env)).toBe(false);
    }
  });

  it("accepts extra browser origins only when ALLOWED_ORIGINS lists them", () => {
    const withExtra = { ...env, ALLOWED_ORIGINS: "https://app.example.com, https://admin.example.com" };
    expect(allowedOrigins(withExtra)).toEqual([EXAMPLE, "https://app.example.com", "https://admin.example.com"]);
    expect(originAllowed(new Request(MCP_URL, { headers: { Origin: "https://app.example.com" } }), withExtra)).toBe(true);
    // Whitespace and trailing slashes are normalised, not compared as strings.
    expect(originAllowed(new Request(MCP_URL, { headers: { Origin: "https://admin.example.com/" } }), withExtra)).toBe(true);
    expect(originAllowed(new Request(MCP_URL, { headers: { Origin: "https://other.example.com" } }), withExtra)).toBe(false);
  });
});

describe("the MCP endpoint with a browser origin", () => {
  it("answers a preflight before authentication, with the headers a client needs", async () => {
    const response = await exports.default.fetch(
      mcpRequest({ method: "OPTIONS", origin: EXAMPLE, preflightHeaders: "authorization, mcp-protocol-version" }),
    );
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe(EXAMPLE);
    expect(response.headers.get("access-control-allow-methods")).toContain("POST");
    const allowed = response.headers.get("access-control-allow-headers") ?? "";
    for (const header of ["authorization", "content-type", "mcp-protocol-version", "mcp-method", "mcp-name"]) {
      expect(allowed).toContain(header);
    }
    expect(response.headers.get("vary")).toContain("Origin");
  });

  it("refuses a request from another origin with 403, without CORS headers", async () => {
    const response = await exports.default.fetch(mcpRequest({ origin: "https://evil.example" }));
    expect(response.status).toBe(403);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("opaque origin Origin: null gets 401 OAuth challenge for desktop clients", async () => {
    const response = await exports.default.fetch(mcpRequest({ origin: "null" }));
    // Origin: null is allowed for desktop clients (Claude Desktop, etc.)
    // They receive 401 to start the OAuth sign-in flow.
    expect(response.status).toBe(401);
  });

  it("lets the allowed origin read the 401 challenge that starts sign-in", async () => {
    const response = await exports.default.fetch(mcpRequest({ origin: EXAMPLE }));
    expect(response.status).toBe(401);
    expect(response.headers.get("access-control-allow-origin")).toBe(EXAMPLE);
    expect(response.headers.get("access-control-expose-headers")).toContain("WWW-Authenticate");
    expect(response.headers.get("vary")).toContain("Origin");
  });

  it("serves the allowed origin with its token as before", async () => {
    const user = await currentUser();
    const response = await exports.default.fetch(mcpRequest({ origin: EXAMPLE, token: user.accessToken }));
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe(EXAMPLE);
  });
});
