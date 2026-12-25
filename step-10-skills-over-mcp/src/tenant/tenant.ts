// The tenant module. It is the only code that reads the company membership table,
// and the only code that decides who a request acts for. Tools never read a company
// or user ID from their input; they receive a Tenant that this module built.

import type { Pool, Client } from "pg";

// The two company roles this bootcamp uses (see create-auth.ts).
export type Role = "admin" | "member";

// Isolation tier: shared tables with row-level security, or a dedicated database.
export type TenantTier = "shared" | "enterprise";

// Who is calling, and for which company, as this request sees them.
export type Tenant = {
  userId: string;
  orgId: string;
  role: Role;
  tier: TenantTier;
};

export class AdminRequiredError extends Error {
  constructor(action: string) {
    super(`Only a company admin can ${action}.`);
    this.name = "AdminRequiredError";
  }
}

export class MembershipRequiredError extends Error {
  constructor(action: string) {
    super(`You are no longer a member of this company, so you cannot ${action}.`);
    this.name = "MembershipRequiredError";
  }
}

// Looks up the user's role in the company right now, from D1. It runs on every
// request, so a removed or demoted member loses access on their next call, even if
// their token has not expired yet. Returns null when the user is not a member.
export async function currentRole(db: D1Database, userId: string, orgId: string): Promise<Role | null> {
  const row = await db
    .prepare('SELECT "role" FROM "member" WHERE "organizationId" = ? AND "userId" = ?')
    .bind(orgId, userId)
    .first<{ role: string }>();
  if (!row) return null;
  // Better Auth can store several roles as "admin,member". The higher one wins.
  const roles = row.role.split(",").map((r) => r.trim());
  if (roles.includes("admin")) return "admin";
  if (roles.includes("member")) return "member";
  return null;
}

// Reads the company's isolation tier from the routing table. A company without a
// row is shared; enterprise companies are marked explicitly when provisioned.
async function currentTier(db: D1Database, orgId: string): Promise<TenantTier> {
  const row = await db
    .prepare('SELECT "tier" FROM "tenants" WHERE "org_id" = ?')
    .bind(orgId)
    .first<{ tier: string }>();
  return row?.tier === "enterprise" ? "enterprise" : "shared";
}

// Builds the tenant for a verified token. The user ID (sub) and company (orgId)
// come only from the token's claims. The role is always read fresh from D1, and
// the tier decides which database the router will use.
export async function resolveTenant(
  db: D1Database,
  claims: Record<string, unknown>,
): Promise<Tenant | null> {
  const userId = typeof claims.sub === "string" ? claims.sub : "";
  const orgId = typeof claims.orgId === "string" ? claims.orgId : "";
  if (!userId || !orgId) return null;
  const [role, tier] = await Promise.all([currentRole(db, userId, orgId), currentTier(db, orgId)]);
  return role ? { userId, orgId, role, tier } : null;
}

// Opens a database transaction, sets the company ID per-transaction via
// set_config('app.tenant_id', $1, true), runs the provided async function,
// and commits. This ensures the company setting does not leak across requests
// on pooled Hyperdrive connections. Uses explicit BEGIN/COMMIT/ROLLBACK so
// the transaction is properly scoped and does not persist on the pooled connection.
export async function forTenant<T>(
  pool: Pool,
  tenant: Pick<Tenant, "orgId">,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    // Begin an explicit transaction so the set_config is scoped to it
    await client.query("BEGIN");
    // Set the company ID per-transaction using set_config().
    // SELECT set_config() is the proper way to set a session variable with
    // parameter substitution under Hyperdrive pooled connections, rather
    // than SET LOCAL which does not support $1 parameter placeholders.
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant.orgId]);
    // Run the tool's queries within this transaction
    const result = await fn(client);
    // Commit the transaction, which also ends the set_config effect
    await client.query("COMMIT");
    return result;
  } catch (err) {
    // Rollback on error so the transaction never commits partial changes
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore rollback errors
    }
    throw err;
  } finally {
    // Release the client back to the pool regardless
    client.release();
  }
}
