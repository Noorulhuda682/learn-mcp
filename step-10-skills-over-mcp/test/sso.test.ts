import { env } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { currentRole } from "../src/tenant/tenant";
import { loginPage, ssoSetupPage } from "../src/auth/pages";

// These tests use a fake identity provider at idp.acme.com. Its discovery document,
// token endpoint and JWKS are answered by the stubbed fetch below; the ID token is
// signed with a key generated in this test, so the SSO plugin verifies it exactly as
// it would verify a real provider's token. No network request leaves the test.

const ORIGIN = "https://example.com";
const IDP = "https://idp.acme.com";
const KID = "test-key";

// A throwaway self-signed certificate for the fake SAML identity provider, generated
// for this test only. It identifies the IdP's signing key; it is not a secret and is
// not used to sign anything in the test.
const SAMPLE_IDP_CERT = [
  "MIICrDCCAZQCCQDDfBUarUmY8TANBgkqhkiG9w0BAQsFADAXMRUwEwYDVQQDDAxpZHAuYWNtZS5j",
  "b20wIBcNMjYxMjEwMTMyNzEzWhgPMjEyNjExMTYxMzI3MTNaMBcxFTATBgNVBAMMDGlkcC5hY21l",
  "LmNvbTCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBAOm+kO+Ade2Owj5WGWJcUY/yjYb3",
  "RzXdY9urQWgUrvZHeF+LdQqWcpMSwS2af618XlKd1/+S/MfslXXA+Lp5ItxBaFgivtZqgaO+DT2U",
  "ox/m8lYO94lMG+uDK9IVhSTE+jMcKTZr8PSX+3jHkCE/KVZKt0lm4pRMFukPJ4c0Y/QaG6EVJiOj",
  "g0Doe1xuzlQY+VDQbuBpZ6EFbuFhtT7ajZoT7olg7KyO59eoBvR+B4UCUnwo0zvznsITHxu4RWFg",
  "idOIi/H3JNR6jaEPGVr1Ok3qcpqcWc2avEzJk+IukDtaBeaXIZD/mw0wAiDzyzicbWXnLuaHYi9B",
  "rVRWCVadUecCAwEAATANBgkqhkiG9w0BAQsFAAOCAQEAONfT/zV5AAq3dEXwqsug8BfWEf6fqfTA",
  "aJjDOZ/JSmM2ys6d62AdRM8g+FSmoByxhCWeDpP+eKvCTe7DhWSRKl4j4MPGlNRNJgwST37fU8aN",
  "pmKMUmEZ9ej1H8rOc86iwLeKFFnirqKp8nEJx0dpykY3nVzegLZRgyMYOeGSjxRc+A2xapCYhMJS",
  "96c7do1aoYwC6NUq+GkSDS6L1VRzvCFigr0cLTTvbjekQie/oSvo9l1ORNUoB7DyYv5xZSC8KcYj",
  "9nL43To4qUAaSfoNQQVyTLeNF6Lft2Gih57pCxO22tOXrZwOK9c2OZWK9PFb5dGYC9s56fC4Ug0H",
  "Lanz4A==",
].join("");

type Jar = Map<string, string>;

function b64url(input: Uint8Array | string): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function call(jar: Jar, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { Origin: ORIGIN };
  if (jar.size) headers.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  let payload: string | undefined;
  if (body !== undefined) {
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

// Signs up a user (who becomes admin of their own personal company) and returns the
// cookie jar, user and company. The jar is what a browser would hold after sign-up.
async function signUp(): Promise<{ jar: Jar; userId: string; orgId: string; email: string }> {
  const jar: Jar = new Map();
  const email = `admin-${crypto.randomUUID()}@example.com`;
  const response = await call(jar, "POST", "/api/auth/sign-up/email", {
    name: "Company Admin",
    email,
    password: "correct-horse-battery",
  });
  if (!response.ok) throw new Error(`sign-up failed: ${response.status}`);
  const { user } = await response.json<{ user: { id: string } }>();
  const companies = await (await call(jar, "GET", "/api/auth/organization/list")).json<{ id: string }[]>();
  return { jar, userId: user.id, orgId: companies[0].id, email };
}

describe("company sign-in pages", () => {
  it("offers company sign-in on the login page and links to the setup page", async () => {
    const html = await loginPage("client_id=abc&redirect_uri=https%3A%2F%2Fapp.example.com%2Fcb").text();
    expect(html).toContain("Sign in with your company");
    expect(html).toContain("/api/auth/sign-in/sso");
    expect(html).toContain("/sso-setup");
    // The page may only resume an authorization request, and only on the server's say-so.
    expect(html).toContain('params.has("client_id")');
    expect(html).toContain("/api/auth/oauth2/continue");
  });

  it("serves the setup page from the Worker", async () => {
    const response = await exports.default.fetch(new Request(ORIGIN + "/sso-setup"));
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("/api/auth/sso/register");
    expect(html).toContain("/api/auth/sso/verify-domain");
    expect(html).toContain("SAML 2.0");
  });

  it("does not put caller-supplied values into the setup page", async () => {
    // The setup page takes no query input at all. This checks the page it returns can
    // be built without interpolation of request data.
    const html = await ssoSetupPage().text();
    expect(html).not.toContain("${");
  });
});

describe("registering a company identity provider", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("refuses registration without a session", async () => {
    const response = await call(new Map(), "POST", "/api/auth/sso/register", {
      providerId: "acme",
      issuer: IDP,
      domain: "acme.com",
      oidcConfig: { clientId: "client", clientSecret: "secret" },
    });
    expect(response.status).toBe(401);
  });

  // The setup page offers SAML 2.0 as well as OIDC. This registers one from IdP
  // metadata XML, exactly as the page sends it, and checks the endpoints the page
  // tells the admin to give their IdP. The certificate is a throwaway self-signed
  // one; only its presence matters here, because no assertion is verified.
  it("registers a SAML provider from IdP metadata XML", async () => {
    const admin = await signUp();
    const providerId = `acme-saml-${crypto.randomUUID().slice(0, 8)}`;
    const metadata = `<EntityDescriptor xmlns="urn:oasis:names:tc:SAML:2.0:metadata" entityID="https://idp.acme.com/saml">
  <IDPSSODescriptor WantAuthnRequestsSigned="false" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <KeyDescriptor use="signing">
      <ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#">
        <ds:X509Data><ds:X509Certificate>${SAMPLE_IDP_CERT}</ds:X509Certificate></ds:X509Data>
      </ds:KeyInfo>
    </KeyDescriptor>
    <SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://idp.acme.com/sso"/>
  </IDPSSODescriptor>
</EntityDescriptor>`;

    const response = await call(admin.jar, "POST", "/api/auth/sso/register", {
      providerId,
      // The SP entity ID: this server, which is what the IdP's audience becomes.
      issuer: ORIGIN,
      domain: "acme-saml.example",
      organizationId: admin.orgId,
      samlConfig: {
        entryPoint: "https://idp.acme.com/sso",
        idpMetadata: { metadata },
        wantAssertionsSigned: true,
      },
    });
    expect(response.status).toBe(200);
    const provider = await response.json<{ providerId: string; domainVerificationToken?: string }>();
    expect(provider.providerId).toBe(providerId);
    // The same domain check applies to SAML: nobody signs in before the DNS record.
    expect(provider.domainVerificationToken).toBeTruthy();

    // The metadata document the admin hands to their IdP names this server's ACS URL.
    const sp = await exports.default.fetch(
      new Request(`${ORIGIN}/api/auth/sso/saml2/sp/metadata?providerId=${encodeURIComponent(providerId)}`),
    );
    if (!sp.ok) console.log("sp metadata", sp.status, await sp.clone().text());
    expect(sp.status).toBe(200);
    expect(await sp.text()).toContain(`/api/auth/sso/saml2/sp/acs/${providerId}`);
  });

  it("refuses a member who is not a company admin", async () => {
    const admin = await signUp();
    const member = await signUp();
    await env.AUTH_DB!.prepare(
      'INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)',
    )
      .bind(crypto.randomUUID(), admin.orgId, member.userId, "member", Date.now())
      .run();

    const response = await call(member.jar, "POST", "/api/auth/sso/register", {
      providerId: "acme",
      issuer: IDP,
      domain: "acme.com",
      organizationId: admin.orgId,
      oidcConfig: { clientId: "client", clientSecret: "secret" },
    });
    expect(response.status).toBe(403);
  });
});

describe("signing in through a company identity provider", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("creates a member of the company, not an admin, even when the IdP says admin", async () => {
    const admin = await signUp();

    // One RSA key pair signs the fake IdP's ID tokens; its public half is the JWKS.
    const keyPair = (await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const publicJwk = { ...(await crypto.subtle.exportKey("jwk", keyPair.publicKey)), kid: KID, alg: "RS256", use: "sig" };
    const clientId = `client-${crypto.randomUUID()}`;

    const idToken = async () => {
      const now = Math.floor(Date.now() / 1000);
      const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: KID }));
      const payload = b64url(
        JSON.stringify({
          iss: IDP,
          sub: "sso-user-1",
          aud: clientId,
          iat: now,
          exp: now + 300,
          email: "worker@acme.com",
          email_verified: true,
          name: "SSO Worker",
          // The IdP may send groups. They must not become roles in our server.
          groups: ["admins", "finance"],
        }),
      );
      const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keyPair.privateKey, new TextEncoder().encode(`${header}.${payload}`));
      return `${header}.${payload}.${b64url(new Uint8Array(signature))}`;
    };

    const discovery = {
      issuer: IDP,
      authorization_endpoint: `${IDP}/authorize`,
      token_endpoint: `${IDP}/token`,
      jwks_uri: `${IDP}/jwks`,
      response_types_supported: ["code"],
      subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: ["RS256"],
      token_endpoint_auth_methods_supported: ["client_secret_basic"],
    };

    // Only the IdP's own URLs are answered here. Anything else (including the
    // Worker's own endpoints, which use exports.default.fetch) goes to the real fetch.
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.href === `${IDP}/.well-known/openid-configuration`) return Response.json(discovery);
      if (url.href === `${IDP}/jwks`) return Response.json({ keys: [publicJwk] });
      if (url.href === `${IDP}/token`) {
        return Response.json({ access_token: "idp-access-token", token_type: "Bearer", expires_in: 300, id_token: await idToken() });
      }
      return realFetch(input, init);
    });

    const registered = await call(admin.jar, "POST", "/api/auth/sso/register", {
      providerId: "acme",
      issuer: IDP,
      domain: "acme.com",
      organizationId: admin.orgId,
      oidcConfig: { clientId, clientSecret: "idp-client-secret" },
    });
    expect(registered.status).toBe(200);
    const provider = await registered.json<{ providerId: string; domainVerificationToken: string; redirectURI: string }>();
    expect(provider.providerId).toBe("acme");
    expect(provider.domainVerificationToken).toBeTruthy();
    expect(provider.redirectURI).toBe(`${ORIGIN}/api/auth/sso/callback/acme`);

    // Before the DNS TXT record is verified, the provider cannot sign anyone in.
    const blocked = await call(new Map(), "POST", "/api/auth/sign-in/sso", {
      email: "worker@acme.com",
      callbackURL: "/login",
    });
    expect(blocked.status).toBe(401);

    // The test cannot publish DNS. Mark the provider verified, the state the verify
    // endpoint sets after it finds the TXT record.
    await env.AUTH_DB!.prepare('UPDATE "ssoProvider" SET "domainVerified" = 1 WHERE "providerId" = ?')
      .bind("acme")
      .run();

    // Start a fresh sign-in, as a browser with no session would.
    const jar: Jar = new Map();
    const started = await call(jar, "POST", "/api/auth/sign-in/sso", {
      email: "worker@acme.com",
      callbackURL: "/login",
      errorCallbackURL: "/login",
    });
    expect(started.status).toBe(200);
    const { url } = await started.json<{ url: string }>();
    const authorization = new URL(url);
    expect(authorization.origin).toBe(IDP);
    expect(authorization.pathname).toBe("/authorize");
    expect(authorization.searchParams.get("client_id")).toBe(clientId);
    const state = authorization.searchParams.get("state");
    expect(state).toBeTruthy();

    // The IdP sends the browser back with a code. The plugin exchanges it at the
    // (stubbed) token endpoint and verifies the ID token against the (stubbed) JWKS.
    const callback = await call(jar, "GET", `/api/auth/sso/callback/acme?code=test-code&state=${encodeURIComponent(state!)}`);
    expect(callback.status).toBe(302);
    expect(new URL(callback.headers.get("location")!, ORIGIN).pathname).toBe("/login");

    const session = await (await call(jar, "GET", "/api/auth/get-session")).json<{
      user: { id: string; email: string };
    }>();
    expect(session.user.email).toBe("worker@acme.com");

    // The SSO user is a plain member of the company that owns the provider, even
    // though the ID token carried an "admins" group.
    const membership = await env.AUTH_DB!.prepare(
      'SELECT "role" FROM "member" WHERE "organizationId" = ? AND "userId" = ?',
    )
      .bind(admin.orgId, session.user.id)
      .first<{ role: string }>();
    expect(membership?.role).toBe("member");
    expect(await currentRole(env.AUTH_DB!, session.user.id, admin.orgId)).toBe("member");

    // The personal-company rule still applies: every new user also gets their own
    // company, where they are admin. It is a different company from this one.
    const personal = await env.AUTH_DB!.prepare(
      'SELECT "role" FROM "member" WHERE "userId" = ? AND "organizationId" != ?',
    )
      .bind(session.user.id, admin.orgId)
      .first<{ role: string }>();
    expect(personal?.role).toBe("admin");

    // Access tokens for this user are still issued the normal way, with the company
    // from the session. There is no SSO-specific token path.
    const account = await env.AUTH_DB!.prepare(
      'SELECT "providerId" FROM "account" WHERE "userId" = ? AND "providerId" = ?',
    )
      .bind(session.user.id, "acme")
      .first<{ providerId: string }>();
    expect(account?.providerId).toBe("acme");
  });
});
