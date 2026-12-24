-- Tenant routing metadata. Organization records live in the auth database (D1),
-- so the small routing table lives here too. A company without a row is on the
-- shared tier; a dedicated-tier company gets a row naming its Hyperdrive binding.
CREATE TABLE IF NOT EXISTS "tenants" (
  "org_id" text NOT NULL PRIMARY KEY,
  "tier" text NOT NULL DEFAULT 'shared' CHECK ("tier" IN ('shared', 'enterprise')),
  "database_binding" text NOT NULL DEFAULT 'HYPERDRIVE' CHECK ("database_binding" IN ('HYPERDRIVE', 'HYPERDRIVE_ENTERPRISE')),
  "createdAt" date NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "tenants_tier_idx" ON "tenants" ("tier");
