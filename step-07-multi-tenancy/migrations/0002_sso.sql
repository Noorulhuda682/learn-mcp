-- The SSO plugin's provider table. One row per company identity provider (OIDC or
-- SAML 2.0). Generated with `npx auth generate`, like 0001. organizationId is the
-- company the provider signs people in to; domainVerified must be true before the
-- provider can sign anyone in, and is set by the DNS TXT verification endpoint.
create table "ssoProvider" ("id" text not null primary key, "issuer" text not null, "oidcConfig" text, "samlConfig" text, "userId" text not null references "user" ("id") on delete cascade, "providerId" text not null unique, "organizationId" text, "domain" text not null, "domainVerified" integer);
