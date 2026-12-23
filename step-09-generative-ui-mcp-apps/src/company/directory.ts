import { env } from "cloudflare:workers";
import type { Tenant } from "../tenant/tenant";

export type CompanySummary = {
  id: string;
  name: string;
  active: boolean;
};

// Lists only the companies the signed-in user belongs to. The user ID comes from
// the verified token (tenant.userId), never from tool input; another company's
// membership is never returned.
export async function listMyCompanies(tenant: Tenant): Promise<CompanySummary[]> {
  if (!env.AUTH_DB) throw new Error("AUTH_DB is not configured.");
  const rows = await env.AUTH_DB.prepare(
    `SELECT o."id" AS id, o."name" AS name
       FROM "member" m
       JOIN "organization" o ON o."id" = m."organizationId"
      WHERE m."userId" = ?
      ORDER BY o."name" ASC, o."id" ASC
      LIMIT 100`,
  )
    .bind(tenant.userId)
    .all<{ id: string; name: string }>();
  return rows.results.map((row) => ({
    id: row.id,
    name: row.name,
    active: row.id === tenant.orgId,
  }));
}
