import { env } from "cloudflare:test";
import type { Tenant, TenantTier } from "../../src/tenant/tenant";
import type { TenantDatabase } from "../../src/tenant/router";

// Marks a company as dedicated-tier. The router reads this row from D1 on every
// request through resolveTenant(), so scoping its queries needs no token change.
export async function markEnterprise(orgId: string): Promise<void> {
  await env.AUTH_DB.prepare(
    `INSERT INTO "tenants" ("org_id", "tier", "database_binding")
     VALUES (?, 'enterprise', 'HYPERDRIVE_ENTERPRISE')
     ON CONFLICT("org_id") DO UPDATE SET
       "tier" = excluded."tier",
       "database_binding" = excluded."database_binding"`,
  )
    .bind(orgId)
    .run();
}

export function tenantOf(
  user: { userId: string; orgId: string },
  role: "admin" | "member" = "admin",
  tier: TenantTier = "shared",
): Tenant {
  return { userId: user.userId, orgId: user.orgId, role, tier };
}

export async function seedSalesData(
  db: TenantDatabase,
  tenant: Tenant,
  data: {
    categoryId: string;
    categoryName: string;
    customerId: string;
    customerName: string;
    customerEmail: string;
    customerCity: string;
    productId: string;
    productName: string;
    unitPrice: string;
  },
): Promise<void> {
  await db.withTenant(tenant, async (client) => {
    await client.query(
      `INSERT INTO public.categories (org_id, category_id, category_name)
       VALUES (current_setting('app.tenant_id', true), $1, $2)
       ON CONFLICT (org_id, category_id) DO NOTHING`,
      [data.categoryId, data.categoryName],
    );
    await client.query(
      `INSERT INTO public.products (org_id, product_id, product_name, category_id, unit_price)
       VALUES (current_setting('app.tenant_id', true), $1, $2, $3, $4)
       ON CONFLICT (org_id, product_id) DO NOTHING`,
      [data.productId, data.productName, data.categoryId, data.unitPrice],
    );
    await client.query(
      `INSERT INTO public.customers (org_id, customer_id, customer_name, customer_email, customer_city)
       VALUES (current_setting('app.tenant_id', true), $1, $2, $3, $4)
       ON CONFLICT (org_id, customer_id) DO NOTHING`,
      [data.customerId, data.customerName, data.customerEmail, data.customerCity],
    );
  });
}

export function errorText(reply: {
  result: { isError?: boolean; content: { text: string }[] };
}): string {
  if (!reply.result.isError) throw new Error("Expected an error reply, but the call succeeded.");
  return reply.result.content[0].text;
}
