import { env } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { currentRole, resolveTenant } from "../src/tenant/tenant";
import { createAuth, type AuthEnv } from "../src/auth/create-auth";
import { MCP_URL, currentUser, listTools } from "./helpers";

// A tools/list request with no token, or with the token given.
function mcpPost(token?: string): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": "2026-07-28",
    "Mcp-Method": "tools/list",
  };
  if (token !== undefined) headers.Authorization = `Bearer ${token}`;
  return exports.default.fetch(
    new Request(MCP_URL, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": { name: "auth-test", version: "0.0.1" },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    }),
  );
}

describe("sign-in required on /mcp", () => {
  it("answers a missing token with 401 and points to the discovery document", async () => {
    const response = await mcpPost();
    expect(response.status).toBe(401);
    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge).toMatch(/^Bearer /);
    // RFC 9728: for a resource with a path (/mcp), the metadata URL includes that path.
    const pointer = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
    expect(pointer).toBe("https://example.com/.well-known/oauth-protected-resource/mcp");
    // The URL in the challenge must actually serve the metadata a client needs.
    const metadata = await exports.default.fetch(new Request(pointer!));
    expect(metadata.status).toBe(200);
  });

  it("refuses a token the server did not issue", async () => {
    const response = await mcpPost("not-a-real-token");
    expect(response.status).toBe(401);
  });

  it("serves the protected-resource metadata that the 401 points to", async () => {
    const response = await exports.default.fetch(
      new Request("https://example.com/.well-known/oauth-protected-resource"),
    );
    expect(response.status).toBe(200);
    const metadata = (await response.json()) as { resource: string; authorization_servers: string[] };
    expect(metadata.resource).toBe(MCP_URL);
    expect(metadata.authorization_servers).toEqual(["https://example.com/api/auth"]);
  });

  it("accepts the signed-in user's token", async () => {
    const response = await listTools(2);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { result: { tools: { name: string }[] } };
    expect(body.result.tools.map((t) => t.name).sort()).toEqual([
      "add_policy_document",
      "answer_business_question",
      "compare_designs",
      "create_note",
      "create_order",
      "delete_note",
      "describe_schema",
      "find_products",
      "get_company_settings",
      "get_note",
      "get_sales_summary",
      "invite_member",
      "list_company_members",
      "list_my_companies",
      "list_notes",
      "list_orders",
      "remove_member",
      "search_sales_policy",
      "update_company_playbook",
      "update_company_settings",
    ]);
  });
});

describe("who the token acts for", () => {
  it("carries the user and the company they chose, taken from the verified token", async () => {
    const user = await currentUser();
    const tenant = await resolveTenant(env.AUTH_DB!, { sub: user.userId, orgId: user.orgId });
    expect(tenant).toEqual({ userId: user.userId, orgId: user.orgId, role: "admin", tier: "shared" });
  });

  it("gives no tenant when the token has no company", async () => {
    const user = await currentUser();
    expect(await resolveTenant(env.AUTH_DB!, { sub: user.userId })).toBeNull();
  });

  it("reads the role from the membership table on every call", async () => {
    const user = await currentUser();
    const claims = { sub: user.userId, orgId: user.orgId };

    await env.AUTH_DB!.prepare('UPDATE "member" SET "role" = ? WHERE "userId" = ?').bind("member", user.userId).run();
    expect((await resolveTenant(env.AUTH_DB!, claims))?.role).toBe("member");

    await env.AUTH_DB!.prepare('UPDATE "member" SET "role" = ? WHERE "userId" = ?').bind("admin", user.userId).run();
    expect((await resolveTenant(env.AUTH_DB!, claims))?.role).toBe("admin");
  });

  it("refuses a user the moment they are removed from the company, even with a valid token", async () => {
    const user = await currentUser();
    const removed = await env.AUTH_DB!.prepare('SELECT * FROM "member" WHERE "userId" = ?').bind(user.userId).first<Record<string, unknown>>();
    expect(removed).not.toBeNull();

    await env.AUTH_DB!.prepare('DELETE FROM "member" WHERE "userId" = ?').bind(user.userId).run();
    try {
      expect(await currentRole(env.AUTH_DB!, user.userId, user.orgId)).toBeNull();
      const response = await listTools(3);
      expect(response.status).toBe(403);
      const body = (await response.json()) as { error: string };
      expect(body.error).toBe("forbidden");
    } finally {
      // Put the membership back so later tests in this file see the same user.
      await env.AUTH_DB!.prepare(
        'INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)',
      )
        .bind(crypto.randomUUID(), removed!.organizationId, user.userId, "admin", Date.now())
        .run();
    }

    expect((await listTools(4)).status).toBe(200);
  });
});

describe("authorization-server metadata at every path a client may try", () => {
  it("serves the same document at the bare well-known path and the RFC 8414 path", async () => {
    const bare = await exports.default.fetch(new Request("https://example.com/.well-known/oauth-authorization-server"));
    const rfc8414 = await exports.default.fetch(
      new Request("https://example.com/.well-known/oauth-authorization-server/api/auth"),
    );
    expect(bare.status).toBe(200);
    expect(rfc8414.status).toBe(200);
    const meta = (await bare.json()) as Record<string, unknown>;
    expect(meta.issuer).toBe("https://example.com/api/auth");
    expect(meta.client_id_metadata_document_supported).toBe(true);
    expect((meta.token_endpoint_auth_methods_supported as string[]).includes("none")).toBe(true);
    expect(meta.registration_endpoint).toBe("https://example.com/api/auth/oauth2/register");
  });
});

describe("secret and origin settings", () => {
  // A weak secret is refused when the config is built, before any request is served.
  it("refuses a secret shorter than 32 characters", () => {
    expect(() =>
      createAuth({ BETTER_AUTH_URL: "https://example.com", BETTER_AUTH_SECRET: "too-short" } as AuthEnv),
    ).toThrow("at least 32 characters");
  });

  it("refuses the placeholder secret from .dev.vars.example", () => {
    expect(() =>
      createAuth({
        BETTER_AUTH_URL: "https://example.com",
        BETTER_AUTH_SECRET: "replace-with-a-32-plus-character-secret",
      } as AuthEnv),
    ).toThrow("still the placeholder");
  });

  it("refuses a plain-http public URL", () => {
    expect(() =>
      createAuth({
        BETTER_AUTH_URL: "http://example.com",
        BETTER_AUTH_SECRET: "a-secret-long-enough-to-pass-the-check",
      } as AuthEnv),
    ).toThrow("must be https");
  });

  it("allows http on localhost, so `npm run dev` works", () => {
    expect(() =>
      createAuth({
        ...(env as unknown as AuthEnv),
        BETTER_AUTH_URL: "http://localhost:8787",
        BETTER_AUTH_SECRET: "a-secret-long-enough-to-pass-the-check",
      }),
    ).not.toThrow();
  });

  it("accepts a comma-separated list of https identity provider origins", () => {
    expect(() =>
      createAuth({
        AUTH_DB: env.AUTH_DB!,
        BETTER_AUTH_URL: "https://example.com",
        BETTER_AUTH_SECRET: "a-secret-long-enough-to-pass-the-check",
        SSO_TRUSTED_IDP_ORIGINS: "https://login.microsoftonline.com, https://acme.okta.com",
      } as AuthEnv),
    ).not.toThrow();
  });

  it("refuses a plain-http identity provider origin", () => {
    expect(() =>
      createAuth({
        AUTH_DB: env.AUTH_DB!,
        BETTER_AUTH_URL: "https://example.com",
        BETTER_AUTH_SECRET: "a-secret-long-enough-to-pass-the-check",
        SSO_TRUSTED_IDP_ORIGINS: "http://idp.example.com",
      } as AuthEnv),
    ).toThrow("must be https");
  });

  it("refuses an identity provider entry with a path, because origins are compared whole", () => {
    expect(() =>
      createAuth({
        AUTH_DB: env.AUTH_DB!,
        BETTER_AUTH_URL: "https://example.com",
        BETTER_AUTH_SECRET: "a-secret-long-enough-to-pass-the-check",
        SSO_TRUSTED_IDP_ORIGINS: "https://idp.example.com/tenant",
      } as AuthEnv),
    ).toThrow("bare origin");
  });
});
