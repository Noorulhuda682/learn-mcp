import { betterAuth, type BetterAuthOptions } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { createAccessControl } from "better-auth/plugins/access";
import { adminAc, defaultStatements, memberAc } from "better-auth/plugins/organization/access";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { D1Dialect } from "kysely-d1";
import { fetchCimdMetadata } from "./cimd-fetch";
import { currentRole } from "../tenant/tenant";

// The type of the database option, so the schema generator can pass its own.
type BetterAuthDatabase = NonNullable<BetterAuthOptions["database"]>;

// The environment this module needs. BETTER_AUTH_URL is the Worker's public origin
// (for local tests, http://localhost:8787). BETTER_AUTH_SECRET signs cookies and
// tokens. Both come from .dev.vars locally and from `wrangler secret put` when deployed.
export type AuthEnv = Env & { BETTER_AUTH_URL: string; BETTER_AUTH_SECRET: string };

// The two company roles this bootcamp uses. Better Auth's default also has "owner";
// we leave it out so every company has exactly one admin tier and one member tier.
const ac = createAccessControl(defaultStatements);
const roles = { admin: adminAc, member: memberAc };

// Builds Better Auth for one request. The D1 binding exists only inside a request,
// so the config cannot be created once at module load. Nothing here keeps request
// data between requests; each call only wires the same settings to that request's env.
export function createAuth(env: AuthEnv, database?: BetterAuthDatabase) {
  const origin = env.BETTER_AUTH_URL;

  return betterAuth({
    baseURL: origin,
    secret: env.BETTER_AUTH_SECRET,
    // Auth data only. Business data never goes in D1 (AGENTS.md). The schema
    // generator passes its own empty database; the Worker always uses D1.
    database: database ?? { dialect: new D1Dialect({ database: env.AUTH_DB }), type: "sqlite" },
    // Sign-in with email and password, so a learner can test the flow without a
    // third-party app. SSO is a later addition.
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
            const orgId = session.activeOrganizationId as string | undefined;
            if (!orgId) return true;
            return (await currentRole(env.AUTH_DB, user.id, orgId)) === null;
          },
          // Consent is stored per company. Fail rather than issue a company-less token.
          consentReferenceId: ({ session }) => {
            const orgId = session.activeOrganizationId as string | undefined;
            if (!orgId) throw new Error("Choose a company before you approve the app.");
            return orgId;
          },
        },
        // Puts the company into the access token as the orgId claim. The verifier
        // reads it from here; no tool takes it as input.
        customAccessTokenClaims: ({ referenceId }) => (referenceId ? { orgId: referenceId } : {}),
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
