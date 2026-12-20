import { env } from "cloudflare:workers";
import { currentRole, type Role, type Tenant } from "./tenant";

// Reads the company's member list. It lives apart from tenant.ts because it reads the
// Workers binding, and tenant.ts must stay loadable by the schema CLI in Node.

export type CompanyMember = {
  userId: string;
  name: string;
  email: string;
  role: Role;
};

// Thrown when someone who is not an admin asks for the member list. The tool turns it
// into a 403-style reply.
export class NotAnAdminError extends Error {
  constructor() {
    super("Only a company admin can list the members.");
    this.name = "NotAnAdminError";
  }
}

// Returns the company's members, for admins only. The role is checked again here, against
// D1, so this function stays safe even if a caller forgets its own check.
export async function listCompanyMembers(tenant: Tenant): Promise<CompanyMember[]> {
  if (!env.AUTH_DB) return [];
  const role = await currentRole(env.AUTH_DB, tenant.userId, tenant.orgId);
  if (role !== "admin") throw new NotAnAdminError();

  const rows = await env.AUTH_DB.prepare(
    `SELECT m."userId", m."role", u."name", u."email"
       FROM "member" m JOIN "user" u ON u."id" = m."userId"
      WHERE m."organizationId" = ?
      ORDER BY u."name" ASC
      LIMIT 100`,
  )
    .bind(tenant.orgId)
    .all<{ userId: string; role: string; name: string; email: string }>();

  return rows.results.map((row) => ({
    userId: row.userId,
    name: row.name,
    email: row.email,
    // Stored as "admin" or "member", possibly with several roles joined by commas.
    role: row.role.split(",").map((r) => r.trim()).includes("admin") ? "admin" : "member",
  }));
}
