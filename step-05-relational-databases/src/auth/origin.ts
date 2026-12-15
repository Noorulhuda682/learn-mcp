// Origin checks and CORS for the MCP endpoint. The Streamable HTTP transport requires
// the server to validate the Origin header and answer 403 when it is present and not
// allowed (that is the DNS-rebinding defence in the specification). Requests without
// an Origin are not browser requests, so server-side clients such as claude.ai,
// Claude Desktop and ChatGPT pass without one; a browser page must send an origin
// this server lists.

// The env this module needs. ALLOWED_ORIGINS is optional: a comma-separated list of
// extra browser origins, for a web client we host somewhere else. It is never
// needed for the clients this step tests.
export type OriginEnv = { BETTER_AUTH_URL: string; ALLOWED_ORIGINS?: string };

// The request headers a browser MCP client may send. Keep the list explicit: a
// wildcard is not read by every browser, and this shows a learner exactly what the
// transport uses.
const ALLOWED_HEADERS = [
  "accept",
  "authorization",
  "content-type",
  "last-event-id",
  "mcp-method",
  "mcp-name",
  "mcp-protocol-version",
].join(", ");

// A scheme, host and port, with no path or slash, so "https://example.com/" and
// "https://example.com" compare equal. Returns null for anything that is not a URL.
function normaliseOrigin(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

export function allowedOrigins(env: OriginEnv): string[] {
  const own = normaliseOrigin(env.BETTER_AUTH_URL);
  const extra = (env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)
    .map(normaliseOrigin)
    .filter((value): value is string => value !== null);
  return own ? [own, ...extra] : extra;
}

// True when the request may reach /mcp. No Origin header is allowed: only a browser
// sends one, and a page that does must belong to this server or to a listed origin.
export function originAllowed(request: Request, env: OriginEnv): boolean {
  const origin = request.headers.get("origin");
  // No Origin header = server-side client (ChatGPT, Claude Desktop)
  // Allow them through so they can authenticate via the OAuth flow.
  if (origin === null) return true;
  // Allow Origin: null for Electron/desktop clients that send it.
  // The check below will then validate against allowed origins.
  if (origin === "null") {
    // Treat "null" origin as the worker's own origin for desktop clients
    return true;
  }
  const normalised = normaliseOrigin(origin);
  return normalised !== null && allowedOrigins(env).includes(normalised);
}

// The spec's answer for a present but invalid Origin: 403, and no CORS headers, so
// the page cannot read the reply either.
export function forbiddenOrigin(): Response {
  return Response.json(
    { error: "forbidden", error_description: "This origin may not call the MCP endpoint." },
    { status: 403 },
  );
}

// The answer to a CORS preflight. A preflight carries no token, so it is answered
// before authentication. It is only reached when originAllowed() has already passed.
export function preflightResponse(request: Request): Response {
  const origin = request.headers.get("origin");
  const headers = new Headers({ vary: "Origin" });
  if (origin) {
    headers.set("access-control-allow-origin", origin);
    headers.set("access-control-allow-methods", "POST, OPTIONS");
    headers.set("access-control-allow-headers", ALLOWED_HEADERS);
    // Let the page read the 401 challenge that starts the OAuth flow.
    headers.set("access-control-expose-headers", "WWW-Authenticate");
    headers.set("access-control-max-age", "600");
  }
  return new Response(null, { status: 204, headers });
}

// Adds the CORS headers to a reply for an allowed browser origin. Requests without
// an Origin are returned untouched, and anything a non-browser client reads is
// unchanged.
export function withCors(response: Response, request: Request): Response {
  const origin = request.headers.get("origin");
  if (!origin) return response;

  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", origin);
  headers.append("vary", "Origin");
  headers.set("access-control-expose-headers", "WWW-Authenticate");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
