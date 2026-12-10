import { createMcpHandler, type StatelessMcpHandler } from "agents/mcp/server";
import type { McpRequestContext } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { createServer } from "./server";
import { createAuth, type AuthEnv } from "./auth/create-auth";
import { choosePage, consentPage, loginPage } from "./auth/pages";
import { resolveTenant, type Tenant } from "./tenant/tenant";

// The MCP server. It is created once at module level, and the factory runs for each
// request. The factory takes the verified tenant from the request's authInfo (see
// tenantFrom below), so each request's tools act only for that user and company.
// Do not export the handler as the default export; Wrangler treats a function
// default export as a class.
export const handler: StatelessMcpHandler = createMcpHandler((ctx) =>
  createServer(handler.notify, tenantFrom(ctx)),
);

// Reads the tenant that /mcp verified for this request. The MCP handler never sees a
// request without it, because every /mcp request goes through requireMcpAuth first.
function tenantFrom(ctx: McpRequestContext): Tenant {
  const tenant = ctx.authInfo?.extra?.tenant as Tenant | undefined;
  if (!tenant) throw new Error("MCP request reached the server without a verified tenant.");
  return tenant;
}

// A 403 for a signed-in user who is no longer a member of the company in their token.
function notAMember(): Response {
  return Response.json(
    {
      error: "forbidden",
      error_description: "You are no longer a member of this company. Ask a company admin to add you back.",
    },
    { status: 403 },
  );
}

// /mcp, behind sign-in. requireMcpAuth checks the bearer token (signature, issuer,
// audience and the mcp:tools scope) and answers a missing or bad token with a 401
// that points to the discovery document. Then the tenant is looked up in D1, so a
// removed member is refused on this very call.
function protectedMcp(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const auth = createAuth(env as AuthEnv);
  const origin = (env as AuthEnv).BETTER_AUTH_URL;
  return requireMcpAuth(
    auth,
    async (req, claims) => {
      const tenant = await resolveTenant(env.AUTH_DB, claims);
      if (!tenant) return notAMember();
      // The verified token goes to the MCP handler as authInfo, not through headers
      // or globals, so the factory above can read it for this request only.
      const token = (req.headers.get("authorization") ?? "").replace(/^Bearer /i, "");
      return handler.fetch(req, {
        authInfo: {
          token,
          clientId: String(claims.client_id ?? ""),
          scopes: String(claims.scope ?? "").split(" ").filter(Boolean),
          resource: new URL(`${origin}/mcp`),
          extra: { tenant },
        },
      });
    },
    { resource: `${origin}/mcp`, requiredScopes: ["mcp:tools"] },
  )(request);
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);

    // Some MCP clients (ChatGPT among them) read the authorization-server metadata from
    // the bare well-known path, not from the RFC 8414 path that follows the /api/auth
    // issuer. Serve the same document at both, so no client gets a 404 and stops.
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      const metadataUrl = new URL("/api/auth/.well-known/oauth-authorization-server", url);
      return createAuth(env as AuthEnv).handler(new Request(metadataUrl, request));
    }

    // Better Auth: sign-in, sign-up, the OAuth endpoints (/api/auth/oauth2/*) and
    // the discovery documents (/.well-known/*) that MCP clients read first.
    if (url.pathname.startsWith("/api/auth/") || url.pathname.startsWith("/.well-known/")) {
      return createAuth(env as AuthEnv).handler(request);
    }

    // The pages the OAuth flow sends the user to. Better Auth puts the signed
    // authorization request in this page's query string, and the pages send that
    // whole string back as `oauth_query` so Better Auth can resume the request.
    const oauthQuery = url.search.replace(/^\?/, "");
    if (url.pathname === "/login") return loginPage(oauthQuery);
    if (url.pathname === "/choose-company") return choosePage(oauthQuery);
    if (url.pathname === "/consent") return consentPage(oauthQuery);

    if (url.pathname === "/mcp") return protectedMcp(request, env, ctx);

    return new Response("Not found. The MCP endpoint is /mcp.", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
