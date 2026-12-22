import { createMcpHandler, type StatelessMcpHandler } from "agents/mcp/server";
import type { McpRequestContext } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { createServer } from "./server";
import { createAuth, type AuthEnv } from "./auth/create-auth";
import { acceptInvitationPage, choosePage, consentPage, loginPage, ssoSetupPage } from "./auth/pages";
import { forbiddenOrigin, originAllowed, preflightResponse, withCors } from "./auth/origin";
import { resolveTenant, type Tenant } from "./tenant/tenant";
import { createTenantRouter, type TenantDatabase } from "./tenant/router";
import { acceptInvitation } from "./company/accept-invitation";

// A tenant router creates its Hyperdrive pools lazily for one request. Workers
// close sockets when a request ends, so a router or pool kept at module scope
// would hand the next request a dead connection. Build a fresh router and MCP
// handler per /mcp call, and let the runtime close the sockets afterwards.
// We do not call pool.end(): pg-cloudflare surfaces a rejected socket read as an
// unhandled rejection when a pool is ended while a connection is still reading.
function createRequestHandler(db: TenantDatabase, env: Env): StatelessMcpHandler {
  const handler: StatelessMcpHandler = createMcpHandler(
    (ctx) => createServer(handler.notify, tenantFrom(ctx), db, env),
    { corsOptions: false, allowedOriginHostnames: "*" },
  );
  return handler;
}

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
// removed member loses access on their next call. The tenant carries the company's
// tier, and the router picks the shared or dedicated Hyperdrive binding from it.
function protectedMcp(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  db: TenantDatabase,
): Promise<Response> {
  const handler = createRequestHandler(db, env);
  const auth = createAuth(env as AuthEnv);
  const origin = (env as AuthEnv).BETTER_AUTH_URL;
  return requireMcpAuth(
    auth,
    async (req, claims) => {
      if (!env.AUTH_DB) return notAMember();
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
    // The page a company admin uses to register the company's identity provider.
    // Better Auth's /api/auth/sso/* endpoints do the work and enforce the rights;
    // this page only collects the details and shows the DNS record to publish.
    if (url.pathname === "/sso-setup") return ssoSetupPage();

    // The invitation acceptance page. Invitations are accepted only by a signed-in
    // user whose verified email matches the invitation; the server sends no email,
    // so the admin shares the link out of band.
    if (url.pathname === "/accept-invitation") {
      const queryId = url.searchParams.get("id");
      if (request.method === "POST") {
        const outcome = await acceptInvitation(request, queryId);
        return acceptInvitationPage(queryId, outcome.message, outcome.status);
      }
      return acceptInvitationPage(queryId);
    }

    if (url.pathname === "/mcp") {
      // A browser page must come from an origin this server allows (MCP 2026-07-28,
      // Streamable HTTP: validate Origin, answer 403 when it is present and invalid).
      // Server-side clients send no Origin and pass. The preflight is answered before
      // authentication because it carries no token.
      if (!originAllowed(request, env as AuthEnv)) return forbiddenOrigin();
      if (request.method === "OPTIONS") return preflightResponse(request);
      const db = createTenantRouter(env);
      return withCors(await protectedMcp(request, env, ctx, db), request);
    }

    return new Response("Not found. The MCP endpoint is /mcp.", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
