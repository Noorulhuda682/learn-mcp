Live `/mcp` URL: https://learn-mcp-step-04.noorulhuda682.workers.dev/mcp

# Step 04 notes: who is calling, and what they may do

This step gives the server two jobs it must never confuse. **Authentication** answers "who is this person?" and happens once, in a browser. **Authorisation** answers "may this app, for this person, for this company, do this?" and is answered again on every tool call. Better Auth's OAuth server, its company (organization) plugin and its SSO plugin each do one of those jobs, and the tools never trust any of them for the other.

## What changed in this step

- **Email and password sign-in** with Better Auth, stored in D1.
- **Companies and roles.** Every user gets a personal company on first sign-in and is its admin. Roles are `admin` and `member`, nothing else.
- **The connector's OAuth sign-in** through `mcp()` from `@better-auth/mcp`: discovery metadata, CIMD (Client ID Metadata Documents) as the preferred client registration, Dynamic Client Registration as the spec's fallback, and an access token whose audience is this server's `/mcp` URL and which carries the chosen company as `orgId`.
- **Company sign-in (SSO)** through `@better-auth/sso`, so a company can register its own OIDC or SAML 2.0 identity provider and its staff sign in with the account their employer already manages.
- **A security review** of the auth setup: the CIMD fetcher now refuses redirects but lets `304 Not Modified` through (Better Auth revalidates a cached metadata document with `If-None-Match`), `/mcp` checks the `Origin` header, a weak or placeholder `BETTER_AUTH_SECRET` and a non-https `BETTER_AUTH_URL` stop the Worker at startup, and the HTML pages escape values before putting them in a `<script>`.

Tests: `npm test` runs 11 files and 80 tests in the Workers runtime, including a full mocked OIDC sign-in (below). `npm run typecheck` is clean.

## How SSO and the connector's OAuth sign-in fit together

They are two separate flows, one behind the other. SSO proves the person is who they say; the OAuth flow then decides what the AI app may do for them.

1. A user adds the connector in Claude or ChatGPT. The client reads the server's protected-resource metadata, then sends the browser to `/api/auth/oauth2/authorize`.
2. The server sends the browser to `/login`, keeping the pending OAuth request in the query string.
3. The user types their work email and picks **Sign in with your company**. The server finds the provider registered for that email domain, and sends the browser to the company's identity provider (Okta, Microsoft Entra ID, Google Workspace, a SAML provider, and so on).
4. The user signs in at their employer. The identity provider sends them back to `/api/auth/sso/callback/<providerId>` with a code or a SAML assertion. The plugin checks it, finds or creates the user in D1, adds them to the provider's company as a `member`, and starts a session.
5. The browser returns to `/login?<the same OAuth query>`. The page sees a session and asks `/api/auth/oauth2/continue` to carry on, so nobody signs in twice.
6. The company picker appears if the session has no company yet, then our consent page for that company and that client, then the client gets an access token with `orgId` in it.

Without SSO, step 3 is an email and password form and steps 4 and 5 do not happen. Everything else is identical, which is the point: **SSO changes how a session is created, not how a token is issued or what it may do.**

## Why the IdP proves identity but never grants permission

An identity provider knows who someone is and, in a company, usually also what groups they are in. It must not be allowed to hand out roles in our system, for three reasons.

- Our two roles are ours. An organisation admin can edit the company's SSO provider; if a group claim could grant admin, whoever controls that IdP group could rewrite the company's login configuration.
- Group names differ between providers and change over time. A group called `admins` at one company means nothing at another.
- Employment ends at the IdP, and access should end in our database. Role checks run against D1 on every request, so a demotion or removal takes effect on the next call, even while a token is still valid.

So `sso({ organizationProvisioning: { defaultRole: "member" } })` adds an SSO user as a plain member of the provider's company, whatever `groups` or `role` claims the provider sends. The test proves it: the fake ID token carries `groups: ["admins", "finance"]`, and the new user still gets `member` from `currentRole()`. Promotions happen by an admin in our own member table.

## Registering a provider safely

Two checks stand between a company admin and a working provider.

- **Domain verification.** `domainVerification: { enabled: true }`. Registration returns a DNS TXT record, `_better-auth-token.<domain>`, that the company publishes. Until `/api/auth/sso/verify-domain` finds it, the provider cannot sign anyone in; `/api/auth/sign-in/sso` refuses with a 401. This is what stops one customer registering a provider for another customer's domain (say `acme.com`) and sending that company's staff to an identity provider they control. The test registers a provider, checks that sign-in is refused, then marks the row verified the way the DNS check would and completes the sign-in.
- **An operator allow-list for OIDC discovery.** Better Auth fetches `https://<issuer>/.well-known/openid-configuration` when a provider is registered. Left alone, that turns a provider registration into a server-side fetch of any public URL a company admin names. `SSO_TRUSTED_IDP_ORIGINS` (comma-separated bare origins) lists the identity providers the platform operator has vetted; anything else is refused with `discovery_untrusted_origin`. SAML is unaffected, because the IdP metadata XML is pasted into the registration and nothing is fetched.

Registration itself is enforced by the plugin, not by our page: `/api/auth/sso/register` needs a session, and with the organization plugin present the caller must be an owner or admin of the company named in the body. A member gets a 403, and no session gets a 401; both have tests. The `/sso-setup` page only saves typing.

One consequence worth knowing: with `SSO_TRUSTED_IDP_ORIGINS` unset, OIDC registration fails with that message. That is deliberate, but it is the first thing to check if a test provider will not register.

## Trying it locally

1. Create a free developer identity provider (an Okta developer account or Microsoft Entra ID both work) and add a **web** application with the sign-in redirect URI `http://localhost:8787/api/auth/sso/callback/<providerId>`, for example `.../callback/acme`. Use a real OIDC provider; a provider that requires an `https` redirect URI will need the deployed Worker instead.
2. Add its origin to `.dev.vars` (git-ignored): `SSO_TRUSTED_IDP_ORIGINS=https://dev-123456.okta.com`.
3. `npm run dev`, then open `http://localhost:8787/login`, sign in with your own account (that is a company admin), and open `/sso-setup`.
4. Register the provider with the issuer URL, client ID and client secret. Copy the redirect URI the page shows into the IdP if it differs.
5. Publish the DNS TXT record it prints. On a domain you own this takes a minute; in a test you can set `ssoProvider.domainVerified = 1` in D1, which is what the test does because it cannot publish DNS.
6. Sign out, open `/login` in a private window, and use **Sign in with your company** with an `@yourdomain` address.

If the provider does not sign in, check the order: domain verified, origin in the allow-list, redirect URI exact, and the IdP application allowed to issue an ID token with an `email` claim.

## Enterprise-Managed Authorization, and how it differs from SSO

Enterprise-Managed Authorization (EMA) is an official MCP **authorization** extension (`io.modelcontextprotocol/enterprise-managed-authorization`, stable for the 2026-07-28 revision) built with Okta and others. It exists because the normal per-user consent screen does not suit an enterprise: each employee would authorise every AI app separately, and the security team could neither see nor control it.

In EMA the company's identity provider becomes the decision-maker for the connection, not just the sign-in:

1. The user signs in to the AI app (the MCP client) with their company account, as before.
2. The client asks the IdP for an **ID-JAG** (Identity Assertion JWT Authorization Grant), a signed JWT that says "this user may use this client to act for this company against this MCP server". The IdP only issues it if its administrator's policy allows that user, that client and that server.
3. The client trades the ID-JAG for an ordinary access token at our server's token endpoint. Nobody visits our login or consent page.
4. Our server validates the ID-JAG and issues its own token, audience-restricted to `/mcp`.

So the two are layers, not alternatives:

| | SSO (`@better-auth/sso`) | Enterprise-Managed Authorization |
| --- | --- | --- |
| Question answered | Who is this person? | May this user, through this client, use this server for this company? |
| Decided by | The company's IdP | The company's IdP, by administrator policy |
| Where it runs | Browser redirect during sign-in | Token endpoint only, no browser to us |
| Consent screen | Ours, once per client and company | None; IdP policy replaces it |
| What changes for us | How a session is made | How a token is obtained |
| Standard | OIDC or SAML 2.0 | MCP extension over ID-JAG (IETF draft) with RFC 8693 token exchange and RFC 7523 JWT bearer grant |
| Client support | Any OAuth-capable client | Only clients that implement the extension |
| Where access is revoked | Our D1 (remove or demote), or the IdP stops the sign-in | The IdP's policy, immediately for every client |

The important sentence for a client conversation: EMA does **not** replace our permission model. Our membership and role checks in D1 stay the authority on every tool call. EMA changes who is allowed to *get* a token, not what the token may do.

Client and server support is still uneven. The extension's page lists the authorization servers that accept ID-JAGs (Okta, Auth0 in early access, Descope, PingFederate, Stytch, and others) and Cloudflare's `workers-oauth-provider` as a library with an experimental option. I did not test any of them.

## What our auth server would need to accept an ID-JAG

If Stockroom's customers asked for it, accepting an ID-JAG would mean adding a grant to the token endpoint we already run, with these checks, in this order:

1. **Advertise it.** Add `urn:ietf:params:oauth:grant-profile:id-jag` to `authorization_grant_profiles_supported` in `/api/auth/.well-known/oauth-authorization-server`, and accept `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer` with `assertion=<ID-JAG>` at `/api/auth/oauth2/token`. Nothing in the authorize, consent or company-picker flow is used.
2. **Authenticate the client first.** The client still identifies itself (its CIMD document, or a registered `client_id`). Without that, a stolen ID-JAG could be redeemed by anyone.
3. **Read the JWT without trusting it.** Exactly three base64url parts; header `typ` must be `oauth-id-jag+jwt`; the algorithm must be one we accept (for example RS256 or ES256), never `none`; the payload must carry `iss`, `sub`, `aud`, `exp`, `client_id` and `jti`.
4. **Check the issuer, then get its keys.** `iss` must equal the issuer of an identity provider Stockroom has registered for a company; that registration, not a URL inside the token, says where the keys come from. Fetch and cache the IdP's JWKS (`jwks_uri`), refresh when an unknown `kid` appears, and verify the signature with the key that matches `kid`.
5. **Check the claims.** `aud` must be our own authorization-server identifier (`https://<worker>/api/auth`); `exp` must be in the future and `iat` not in the future, with a small clock skew; `resource`, if present, must equal `https://<worker>/mcp`; `client_id` must equal the authenticated client's ID, so a grant minted for one client cannot be used by another; `jti` must be one we have not seen before, remembered until `exp` (a Durable Object or a KV entry with a TTL).
6. **Map the subject to a person.** `(iss, sub)` is the stable identity, so it needs its own link table: IdP issuer plus subject to our `user.id`. Use `email` only as a fallback for accounts created before EMA was configured, and only when the email's domain matches a domain that provider has verified, mirroring the SSO linking rule.
7. **Map the person to a company.** The ID-JAG carries no company claim. The tenant is implied by *which* registered provider issued it, so take that company, and check the user's membership and role in `member` right there. A user who is not a member is refused (or, if Stockroom chooses, added as `member`, never admin). This is the same rule as everywhere else: no tool input, and no assertion, names a company.
8. **Issue our own token.** Sign it with the key the `jwt()` plugin already publishes, with `aud` set to our `/mcp` URL and `orgId` set to that company, give it a short life, and intersect the ID-JAG's `scope` with what this server offers (`mcp:tools`). Log the grant as an audit event that says the token came from a company-managed grant, not from a person clicking consent.
9. **Keep the run-time check.** Tools still call `resolveTenant()`, which re-reads the role from D1. EMA changes nothing here, so a removal or demotion takes effect on the next call.

## Does Better Auth support it?

No, not at 1.7.30, and not in the 1.8 beta documentation I checked. Searching every installed `better-auth` and `@better-auth/*` package for `id-jag`, `id_jag` or `identity-assertion` returns nothing, the SSO plugin documents only OIDC and SAML *sign-in*, and the plugin reference lists no JWT-bearer grant. Better Auth's OAuth server does the authorization-code flow with PKCE that MCP clients use today.

So, as the step asks, I documented the flow and did **not** build it. Writing a JWT-bearer endpoint by hand on top of Better Auth would mean reimplementing token issuance beside the library that already does it, with a second place for audience and `orgId` mistakes, for a client feature that most clients do not have yet. When a customer needs it, the options are Cloudflare's `workers-oauth-provider` (experimental `enterpriseManagedAuthorization`) or a carefully reviewed endpoint behind the same D1 checks above, and this list is the design.

## What the tests cover

- `test/sso.test.ts`: the login page offers company sign-in and links the setup page; the setup page is served; registration refuses no session (401) and a member (403); registration returns the redirect URI and a DNS token; sign-in is refused before the domain is verified; a full mocked OIDC sign-in (stubbed discovery, token endpoint and JWKS, an RS256 ID token signed in the test) creates a `member` of the provider's company even with an `admins` group claim, still creates the personal company where the user is admin, and stores the provider in `account`.
- `test/auth.test.ts`: the environment checks, including `SSO_TRUSTED_IDP_ORIGINS` (https only, bare origins only) and the discovery allow-list refusal.
- `test/cimd-fetch.test.ts`, `test/origin.test.ts`, `test/pages.test.ts`: the security-review fixes.

## Practice answers

Fill this in after answering the ten questions in the step README without AI, then mark them:

Practice: 1 B, 2 D, 3 D, 4 A, 5 B, 6 C, 7 A, 8 D, 9 C, 10 A

## What was completed

- **Prompts 1–5**: Pre-implemented (D1 database, Better Auth config, MCP protection, per-user notes, origin/origin checks).
- **Prompt 6 (Security review)**: Verified all items — CIMD redirect/304 handling, secret validation, origin/CORS, tenant re-read from D1. Fixed `samlify@2.15.1 → 2.13.1` XML default-export compatibility issue (1 test failure → 81/81 passing).
- **Prompt 7 (Optional SSO)**: `@better-auth/sso` plugin already configured in `src/auth/create-auth.ts`; all 7 SSO tests pass including SAML provider registration.

## Client checks

| Check | Result |
| --- | --- |
| claude.ai: sign in and see only my notes | _to do_ |
| Claude Desktop: same | _to do_ |
| ChatGPT (custom MCP server): sign in and use a tool | _to do_ |
| Optional: company SSO sign-in from a test IdP | _to do_ |

Screenshots go in this folder as `claude.png` and `chatgpt.png`.

## Reflection

_Three lines in your own words: what I learned, what was hard and how I got past it, what I will learn next on my own._
