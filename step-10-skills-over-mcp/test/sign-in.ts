import { exports } from "cloudflare:workers";
import { env } from "cloudflare:test";

// Gets a real access token for a new test user by running the OAuth flow the way a
// client does: register, authorize with PKCE, sign up, pick a company, approve, and
// exchange the code. The tests never forge a token; they use the one the server issues.

const ORIGIN = "https://example.com";
const REDIRECT = "http://127.0.0.1:9999/callback";

type Jar = Map<string, string>;

function b64url(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// Sends one request to the Worker, carrying the cookies from earlier responses.
async function call(jar: Jar, method: string, path: string, body?: unknown, form?: Record<string, string>) {
  const headers: Record<string, string> = { Origin: ORIGIN };
  if (jar.size) headers.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  let payload: BodyInit | undefined;
  if (form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    payload = new URLSearchParams(form).toString();
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const response = await exports.default.fetch(
    new Request(ORIGIN + path, { method, headers, body: payload, redirect: "manual" }),
  );
  for (const cookie of response.headers.getSetCookie()) {
    const pair = cookie.split(";")[0];
    const at = pair.indexOf("=");
    jar.set(pair.slice(0, at), pair.slice(at + 1));
  }
  return response;
}

// Reads a JSON body, failing with the status and raw body when the request did not
// succeed or the body is not JSON. Without this, a failed OAuth step surfaces later as
// an opaque "Invalid URL string." from the next URL parse.
async function jsonOf<T>(response: Response, step: string): Promise<T> {
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${step} failed (${response.status}): ${text}`);
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`${step} returned non-JSON (${response.status}): ${text}`);
  }
}

// Reads the redirect `url` from a JSON response and validates it before the caller
// parses it. An OAuth error body or a missing/relative URL names the offending step.
async function urlOf(response: Response, step: string): Promise<string> {
  const body = await jsonOf<{ url?: unknown; error?: unknown; error_description?: unknown }>(response, step);
  if (typeof body.url !== "string" || !body.url) {
    throw new Error(`${step} returned no URL: ${JSON.stringify(body)}`);
  }
  try {
    new URL(body.url, ORIGIN);
    return body.url;
  } catch {
    throw new Error(`${step} returned an invalid URL: ${JSON.stringify(body.url)}`);
  }
}

// The query string of a URL the server sent back (for example /login?...).
function queryOf(location: string | null, step = "redirect"): string {
  if (!location) throw new Error(`${step} returned no redirect location`);
  try {
    return new URL(location, ORIGIN).search.slice(1);
  } catch {
    throw new Error(`${step} returned an invalid redirect location: ${JSON.stringify(location)}`);
  }
}

export type TestUser = { accessToken: string; userId: string; orgId: string; email: string; cookieHeader: string };

// Signs up a new user, picks their (only) company and returns an access token for it.
// Options for the test user. joinCompany adds the user to an existing company as a
// member (the test inserts the membership row), then picks that company in the picker.
// email lets a test give the user an address an invitation can match.
export type SignInOptions = { joinCompany?: string; email?: string };

export async function signInNewUser(options: SignInOptions = {}): Promise<TestUser> {
  const jar: Jar = new Map();
  const email = options.email ?? `learner-${crypto.randomUUID()}@example.com`;

  // Dynamic client registration for a native client on a loopback redirect.
  const registered = await jsonOf<{ client_id: string }>(
    await call(jar, "POST", "/api/auth/oauth2/register", {
      client_name: "test client",
      application_type: "native",
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
    "client registration",
  );

  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));

  const authorize = new URLSearchParams({
    client_id: registered.client_id,
    redirect_uri: REDIRECT,
    response_type: "code",
    code_challenge: challenge,
    code_challenge_method: "S256",
    scope: "mcp:tools offline_access",
    resource: `${ORIGIN}/mcp`,
    state: "test-state",
  });
  const toLogin = await call(jar, "GET", `/api/auth/oauth2/authorize?${authorize}`);
  const loginQuery = queryOf(toLogin.headers.get("location"), "authorize");

  // Sign up, then resume the request: the server sends the user to the company picker.
  const signedUp = await call(jar, "POST", "/api/auth/sign-up/email", { name: "Test Learner", email, password: "correct-horse-battery" });
  const newUserId = (await jsonOf<{ user: { id: string } }>(signedUp, "sign-up")).user.id;
  if (options.joinCompany) {
    await env.AUTH_DB!.prepare(
      'INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)',
    )
      .bind(crypto.randomUUID(), options.joinCompany, newUserId, "member", Date.now())
      .run();
  }
  const toPicker = await urlOf(
    await call(jar, "POST", "/api/auth/oauth2/continue", { postLogin: true, oauth_query: loginQuery }),
    "post-login continuation",
  );
  const pickerQuery = queryOf(toPicker, "post-login continuation");

  // The picker lists the user's companies and makes one active.
  const companies = await jsonOf<{ id: string }[]>(
    await call(jar, "GET", "/api/auth/organization/list"),
    "company list",
  );
  const orgId = options.joinCompany ?? companies[0].id;
  const picked = await call(jar, "POST", "/api/auth/organization/set-active", { organizationId: orgId });
  if (!picked.ok) throw new Error(`set-active failed (${picked.status}): ${await picked.text()}`);

  // Resume again: now the server sends the user to the consent page.
  const toConsent = await urlOf(
    await call(jar, "POST", "/api/auth/oauth2/continue", { postLogin: true, oauth_query: pickerQuery }),
    "consent continuation",
  );
  const consentQuery = queryOf(toConsent, "consent continuation");
  const approved = await urlOf(
    await call(jar, "POST", "/api/auth/oauth2/consent", { accept: true, oauth_query: consentQuery }),
    "consent",
  );
  let approvedUrl: URL;
  try {
    approvedUrl = new URL(approved);
  } catch {
    throw new Error(`consent returned a non-absolute URL: ${JSON.stringify(approved)}`);
  }
  const code = approvedUrl.searchParams.get("code");
  if (!code) throw new Error(`consent did not return a code (redirected to ${approved})`);

  const tokens = await jsonOf<{ access_token: string }>(
    await call(jar, "POST", "/api/auth/oauth2/token", undefined, {
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT,
      client_id: registered.client_id,
      code_verifier: verifier,
      resource: `${ORIGIN}/mcp`,
    }),
    "token exchange",
  );

  const claims = JSON.parse(atob(tokens.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
  const cookieHeader = [...jar].map(([key, value]) => `${key}=${value}`).join("; ");
  return { accessToken: tokens.access_token, userId: claims.sub, orgId, email, cookieHeader };
}

// The default signed-in user for a test file, created on first use.
let defaultSession: Promise<TestUser> | undefined;
export function currentUser(): Promise<TestUser> {
  defaultSession ??= signInNewUser();
  return defaultSession;
}
