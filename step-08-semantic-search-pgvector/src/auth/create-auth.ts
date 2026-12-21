import { betterAuth, type BetterAuthOptions } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { createAccessControl } from "better-auth/plugins/access";
import {
  adminAc,
  defaultStatements,
  memberAc,
} from "better-auth/plugins/organization/access";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { sso } from "@better-auth/sso";
import { D1Dialect } from "kysely-d1";
import { fetchCimdMetadata } from "./cimd-fetch";
import { currentRole } from "../tenant/tenant";

// The type of the database option, so the schema generator can pass its own.
type BetterAuthDatabase = NonNullable<BetterAuthOptions["database"]>;

// The environment this module needs. BETTER_AUTH_URL is the Worker's public origin
// (for local tests, http://localhost:8787). BETTER_AUTH_SECRET signs cookies and
// tokens. SSO_TRUSTED_IDP_ORIGINS is optional: a comma-separated list of identity
// provider origins that companies may register through OIDC discovery. Better Auth
// only fetches a discovery document from an origin listed here, so the operator lists
// the providers they have vetted. All of them come from .dev.vars locally and from
// `wrangler secret put` when deployed.
export type AuthEnv = Env & {
  BETTER_AUTH_URL: string;
  BETTER_AUTH_SECRET: string;
  SSO_TRUSTED_IDP_ORIGINS?: string;
};

// The two company roles this bootcamp uses. Better Auth's default also has "owner";
// we leave it out so every company has exactly one admin tier and one member tier.
const ac = createAccessControl(defaultStatements);
const roles = { admin: adminAc, member: memberAc };

// True for the loopback names allowed to use plain http in local development.
function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]"
  );
}

// Fails fast on a missing or weak auth environment. Better Auth only warns about a
// short secret, and a short or published secret lets anyone forge session cookies and
// access tokens, so the Worker refuses to run instead. The schema CLI passes its own
// database and is skipped: it never serves a request, and it runs with a throwaway
// secret.
function assertAuthEnv(env: AuthEnv): void {
  const secret = env.BETTER_AUTH_SECRET ?? "";
  if (secret.includes("replace-with")) {
    throw new Error(
      "BETTER_AUTH_SECRET is still the placeholder from .dev.vars.example. Generate a real one with `openssl rand -base64 32` and set it with `wrangler secret put BETTER_AUTH_SECRET`.",
    );
  }
  if (secret.length < 32) {
    throw new Error(
      "BETTER_AUTH_SECRET must be at least 32 characters. Set it with `wrangler secret put BETTER_AUTH_SECRET` when deployed, and in .dev.vars locally.",
    );
  }
  let url: URL;
  try {
    url = new URL(env.BETTER_AUTH_URL);
  } catch {
    throw new Error(
      `BETTER_AUTH_URL must be an absolute URL. Got "${env.BETTER_AUTH_URL}".`,
    );
  }
  const loopback = isLoopbackHost(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new Error(
      "BETTER_AUTH_URL must be https, except on localhost for local development.",
    );
  }
}

// Reads the optional list of identity provider origins that may use OIDC discovery.
// Better Auth compares origins, not prefixes, so an entry must be a bare origin with
// no path. Plain http is allowed only for a local IdP on loopback.
function trustedIdpOrigins(env: AuthEnv): string[] {
  const origins = (env.SSO_TRUSTED_IDP_ORIGINS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  for (const value of origins) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new Error(
        `SSO_TRUSTED_IDP_ORIGINS contains "${value}", which is not an absolute URL.`,
      );
    }
    if (
      url.protocol !== "https:" &&
      !(url.protocol === "http:" && isLoopbackHost(url.hostname))
    ) {
      throw new Error(
        `SSO_TRUSTED_IDP_ORIGINS entry "${value}" must be https, except on localhost.`,
      );
    }
    if (url.origin !== value.replace(/\/$/, "")) {
      throw new Error(
        `SSO_TRUSTED_IDP_ORIGINS entry "${value}" must be a bare origin, such as https://idp.example.com.`,
      );
    }
  }
  return origins;
}

// Builds Better Auth for one request. The D1 binding exists only inside a request,
// so the config cannot be created once at module load. Nothing here keeps request
// data between requests; each call only wires the same settings to that request's env.
export function createAuth(env: AuthEnv, database?: BetterAuthDatabase) {
  // Validate settings before constructing Better Auth. When no database is passed,
  // require the D1 binding here, before oauth-provider's startup seeding tries to
  // query an undefined database. The schema CLI passes its own database instead.
  if (!database) assertAuthEnv(env);
  const origin = env.BETTER_AUTH_URL;
  const idpOrigins = trustedIdpOrigins(env);

  let effectiveDatabase: BetterAuthDatabase;
  if (database) {
    effectiveDatabase = { dialect: new D1Dialect({ database }), type: "sqlite" };
  } else {
    const db = env.AUTH_DB;
    if (!db) throw new Error("AUTH_DB is not configured. Bind a D1 database named AUTH_DB.");
    effectiveDatabase = { dialect: new D1Dialect({ database: db }), type: "sqlite" };
  }

  return betterAuth({
    baseURL: origin,
    secret: env.BETTER_AUTH_SECRET,
    // OIDC discovery is fetched only from an origin in this list, which is the
    // operator's allow-list of vetted identity providers. Registration of a provider
    // at any other origin is refused (SAML needs no server-side discovery).
    trustedOrigins: idpOrigins,
    // Auth data only. Business data never goes in D1 (AGENTS.md). The schema
    // generator passes its own empty database; the Worker always uses D1.
    database: effectiveDatabase,
    // Sign-in with email and password, so a learner can test the flow without a
    // third-party app. Company sign-in (SSO) is added by the sso() plugin below and
    // runs beside this, not instead of it.
    emailAndPassword: { enabled: true },
    // Turns off the /token route from the jwt plugin. The OAuth provider inside mcp()
    // already serves /oauth2/token, and two token endpoints would be confusing.
    disabledPaths: ["/token"],
    databaseHooks: {
      user: {
        create: {
          // Every new user gets a personal company and is its admin, so the first
          // sign-in always leaves them with a company (AGENTS.md, multi-tenancy).
          after: async (user, context) => {
            if (!context) return;
            const adapter = context.context.adapter;
            const now = new Date();
            const org = await adapter.create({
              model: "organization",
              data: {
                name: `${user.name || user.email}'s company`,
                slug: `personal-${user.id}`,
                createdAt: now,
              },
            });
            await adapter.create({
              model: "member",
              data: {
                organizationId: org.id,
                userId: user.id,
                role: "admin",
                createdAt: now,
              },
            });
          },
        },
      },
    },
    plugins: [
      // Signs the access tokens with a key the server holds. The resource server
      // checks signatures against the public keys this plugin publishes (JWKS).
      // disableSettingJwtHeader stops Better Auth adding a JWT header to every response.
      jwt({ disableSettingJwtHeader: true }),
      // Companies (tenants) and roles. creatorRole "admin" gives the personal
      // company's creator the admin role. roles lists the only two roles we use.
      organization({ ac, roles, creatorRole: "admin" }),
      // Sign in with a company's own identity provider (OIDC or SAML 2.0).
      //
      // SSO and the connector's OAuth sign-in are two different jobs. SSO answers
      // "who is this person?" and happens once, in the browser, when the user signs
      // in to this server. The MCP OAuth flow (mcp(), above) answers "may this AI
      // app act for this person, for this company?" and is what Claude or ChatGPT
      // runs when the connector is added. After SSO signs the person in, the browser
      // returns to /login, the pending OAuth request continues, and the connector
      // gets its own access token as usual. The token still carries the company as
      // orgId, and the role is still read from D1 on every call.
      //
      // The IdP proves identity; it does not grant permissions. An SSO user joins
      // the provider's company as a plain member (defaultRole), even if the IdP
      // sends groups or an "admin" claim. Promotions happen in our own member table.
      // IdP claims must never become roles: an organization admin can edit the SSO
      // provider, so a group claim that granted admin would let the IdP's group
      // owner take over the company's login configuration.
      sso({
        organizationProvisioning: { defaultRole: "member" },
        // Owners and admins of a company can register its provider through
        // /api/auth/sso/register. Everyone who can prove they control the company's
        // email domain (a DNS TXT record) may then sign in. Without this check, any
        // signed-in user could register a provider for another company's domain and
        // send that company's staff to an identity provider they control.
        domainVerification: { enabled: true },
      }),
      // The OAuth server for MCP. It is the OAuth provider itself, so do not also
      // register oauthProvider(). It serves the discovery documents and the
      // /oauth2/* endpoints under /api/auth.
      mcp({
        // Pages the user sees when signing in and approving a client. They are
        // served by this Worker (src/index.ts).
        loginPage: "/login",
        consentPage: "/consent",
        // The token audience: a token is accepted only for this exact MCP URL (RFC 8707).
        resource: `${origin}/mcp`,
        // mcp:tools is the scope a token needs to call tools. offline_access asks for
        // a refresh token, so a connector keeps working without a fresh sign-in.
        scopes: ["mcp:tools", "offline_access"],
        // Dynamic Client Registration, kept as the fallback the spec still allows.
        // Clients that don't use a metadata document can still register here.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // The company choice. After sign-in, a user who has not yet picked an active
        // company is sent to /choose-company. The picked company is the consent
        // "reference", so the user approves the client for that company, and the
        // company goes into the token as orgId.
        postLogin: {
          page: "/choose-company",
          // Ask for the picker unless the session's company is one the user belongs
          // to right now. This is checked against D1 again, not trusted from the session.
          shouldRedirect: async ({ user, session }) => {
            const db = env.AUTH_DB;
            if (!db) throw new Error("AUTH_DB is required to check company membership");
            const orgId = session.activeOrganizationId as string | undefined;
            if (!orgId) return true;
            return (await currentRole(db, user.id, orgId)) === null;
          },
          // Consent is stored per company. Fail rather than issue a company-less token.
          consentReferenceId: ({ session }) => {
            const orgId = session.activeOrganizationId as string | undefined;
            if (!orgId)
              throw new Error("Choose a company before you approve the app.");
            return orgId;
          },
        },
        // Puts the company into the access token as the orgId claim. The verifier
        // reads it from here; no tool takes it as input.
        customAccessTokenClaims: ({ referenceId }) =>
          referenceId ? { orgId: referenceId } : {},
      }),
      // Client ID Metadata Documents: a client uses an https URL as its client_id and
      // the server fetches its description. This is the preferred method. The Node
      // fetcher from @better-auth/cimd/node can't run on Workers, so we use our own
      // fetch (src/auth/cimd-fetch.ts) that enforces the same safety rules.
      cimd({
        fetchClientMetadataResource: fetchCimdMetadata,
        // The 2026-07-28 profile: a metadata document must carry client_id,
        // client_name and redirect_uris.
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
  });
}
