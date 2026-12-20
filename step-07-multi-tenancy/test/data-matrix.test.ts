import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { Pool } from "pg";
import { forTenant, type Tenant } from "../src/tenant/tenant";
import { callToolAs, readReply, signInNewUser, type TestUser, type ToolReply } from "./helpers";

// The data matrix test (book lesson 19.12): act as one company against the real
// business tables and tools, and prove another company's rows are unreachable.
// These tests use a local Postgres database through Hyperdrive (see vitest.config.mts),
// with the business schema and postgres/migrations/0003_rls_policies.sql applied.
// Each signed-in user gets a fresh company, so each test owns its own rows.

const BUSINESS_TABLES = ["categories", "customers", "order_items", "orders", "products"];

type OrderSummary = {
  orderId: string;
  customerId: string;
  customerName: string;
  total: string;
  productNames: string[];
};

type CreatedOrder = {
  orderId: string;
  customerId: string;
  total: string;
  items: { productId: string; quantity: number; unitPrice: string }[];
};

function tenantOf(user: TestUser): Tenant {
  return { userId: user.userId, orgId: user.orgId, role: "admin", tier: "shared" };
}

async function seedCompany(
  pool: Pool,
  user: TestUser,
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
  // Every row is written under the company's tenant transaction, so RLS WITH CHECK
  // accepts only this company's org_id. The same IDs can exist for another company
  // because every primary key starts with org_id.
  await forTenant(pool, tenantOf(user), async (client) => {
    await client.query(
      `INSERT INTO public.categories (org_id, category_id, category_name)
       VALUES (current_setting('app.tenant_id', true), $1, $2)`,
      [data.categoryId, data.categoryName],
    );
    await client.query(
      `INSERT INTO public.products (org_id, product_id, product_name, category_id, unit_price)
       VALUES (current_setting('app.tenant_id', true), $1, $2, $3, $4)`,
      [data.productId, data.productName, data.categoryId, data.unitPrice],
    );
    await client.query(
      `INSERT INTO public.customers (org_id, customer_id, customer_name, customer_email, customer_city)
       VALUES (current_setting('app.tenant_id', true), $1, $2, $3, $4)`,
      [data.customerId, data.customerName, data.customerEmail, data.customerCity],
    );
  });
}

async function addCustomer(
  pool: Pool,
  user: TestUser,
  customer: { id: string; name: string; email: string; city: string },
): Promise<void> {
  await forTenant(pool, tenantOf(user), async (client) => {
    await client.query(
      `INSERT INTO public.customers (org_id, customer_id, customer_name, customer_email, customer_city)
       VALUES (current_setting('app.tenant_id', true), $1, $2, $3, $4)`,
      [customer.id, customer.name, customer.email, customer.city],
    );
  });
}

async function addProduct(
  pool: Pool,
  user: TestUser,
  product: { id: string; name: string; categoryId: string; unitPrice: string },
): Promise<void> {
  await forTenant(pool, tenantOf(user), async (client) => {
    await client.query(
      `INSERT INTO public.products (org_id, product_id, product_name, category_id, unit_price)
       VALUES (current_setting('app.tenant_id', true), $1, $2, $3, $4)`,
      [product.id, product.name, product.categoryId, product.unitPrice],
    );
  });
}

function errorText(reply: ToolReply): string {
  expect(reply.result.isError).toBe(true);
  return reply.result.content[0].text;
}

function normalizeId(text: string, id: string): string {
  return text.split(id).join("<id>");
}

// One pool for this test file. Every test signs in fresh users, so their rows
// belong to new companies and never clash. Do not call pool.end(): with
// pg-cloudflare, ending a pool while its sockets are still reading rejects
// inside the socket reader with "This socket has been closed."
const hyperdrive = env.HYPERDRIVE;
if (!hyperdrive) throw new Error("HYPERDRIVE binding is required for data-matrix tests.");
const pool = new Pool({
  connectionString: hyperdrive.connectionString,
  connectionTimeoutMillis: 5000,
  query_timeout: 10000,
});

describe("Data matrix: Row-level security across all tables and tools", () => {
  let ada: TestUser;
  let grace: TestUser;

  beforeEach(async () => {
    ada = await signInNewUser();
    grace = await signInNewUser();
    expect(ada.orgId).not.toBe(grace.orgId);
  });

  it("company A cannot see company B's orders, and vice versa", async () => {
    await seedCompany(pool, ada, {
      categoryId: "cat-1",
      categoryName: "Ada Category",
      customerId: "cust-1",
      customerName: "Ada's Customer",
      customerEmail: "customer@ada.example",
      customerCity: "Lahore",
      productId: "laptop-pro",
      productName: "Ada Laptop",
      unitPrice: "100.00",
    });
    await seedCompany(pool, grace, {
      categoryId: "cat-1",
      categoryName: "Grace Category",
      customerId: "cust-1",
      customerName: "Grace's Customer",
      customerEmail: "customer@grace.example",
      customerCity: "Karachi",
      productId: "laptop-pro",
      productName: "Grace Laptop",
      unitPrice: "200.00",
    });
    // Rows that exist only in Ada's company, for cross-company write attempts.
    await addCustomer(pool, ada, {
      id: "ada-only-customer",
      name: "Ada Exclusive Customer",
      email: "exclusive@ada.example",
      city: "Islamabad",
    });
    await addProduct(pool, ada, {
      id: "ada-only-product",
      name: "Ada Exclusive Product",
      categoryId: "cat-1",
      unitPrice: "999.00",
    });

    // Each company creates an order using the same customer and product IDs. The
    // prices differ, so the totals prove each company got its own rows.
    const adaCreated = await readReply(
      await callToolAs(ada, 1, "create_order", {
        customerId: "cust-1",
        productIds: ["laptop-pro"],
        quantities: [2],
      }),
    );
    expect(adaCreated.result.isError).toBeUndefined();
    const adaOrder = adaCreated.result.structuredContent as CreatedOrder;
    expect(adaOrder.total).toBe("200.00");
    expect(adaOrder.items).toEqual([{ productId: "laptop-pro", quantity: 2, unitPrice: "100.00" }]);
    expect(adaCreated.result.content[0].text).toContain(adaOrder.orderId);
    expect(adaCreated.result.content[0].text).toContain("Ada's Customer");
    expect(adaCreated.result.content[0].text).toContain("$200.00");

    const graceCreated = await readReply(
      await callToolAs(grace, 2, "create_order", {
        customerId: "cust-1",
        productIds: ["laptop-pro"],
        quantities: [2],
      }),
    );
    expect(graceCreated.result.isError).toBeUndefined();
    const graceOrder = graceCreated.result.structuredContent as CreatedOrder;
    expect(graceOrder.total).toBe("400.00");
    expect(graceOrder.items).toEqual([{ productId: "laptop-pro", quantity: 2, unitPrice: "200.00" }]);
    expect(graceCreated.result.content[0].text).toContain(graceOrder.orderId);
    expect(graceCreated.result.content[0].text).toContain("Grace's Customer");
    expect(graceCreated.result.content[0].text).toContain("$400.00");
    expect(graceOrder.orderId).not.toBe(adaOrder.orderId);

    // Each list contains only the caller's own order, with the caller's own names and totals.
    const adaList = await readReply(await callToolAs(ada, 3, "list_orders", { limit: 50 }));
    expect(adaList.result.isError).toBeUndefined();
    const adaOrders = adaList.result.structuredContent?.orders as OrderSummary[];
    expect(adaOrders.map((o) => o.orderId)).toEqual([adaOrder.orderId]);
    expect(adaOrders[0].customerName).toBe("Ada's Customer");
    expect(adaOrders[0].productNames).toEqual(["Ada Laptop"]);
    expect(adaOrders[0].total).toBe("200.00");
    expect(JSON.stringify(adaList.result)).not.toContain(graceOrder.orderId);
    expect(JSON.stringify(adaList.result)).not.toContain("Grace");

    const graceList = await readReply(await callToolAs(grace, 4, "list_orders", { limit: 50 }));
    expect(graceList.result.isError).toBeUndefined();
    const graceOrders = graceList.result.structuredContent?.orders as OrderSummary[];
    expect(graceOrders.map((o) => o.orderId)).toEqual([graceOrder.orderId]);
    expect(graceOrders[0].customerName).toBe("Grace's Customer");
    expect(graceOrders[0].productNames).toEqual(["Grace Laptop"]);
    expect(graceOrders[0].total).toBe("400.00");
    expect(JSON.stringify(graceList.result)).not.toContain(adaOrder.orderId);
    expect(JSON.stringify(graceList.result)).not.toContain("Ada");

    // Sales summaries roll up only the caller's rows as well.
    const adaSummary = await readReply(
      await callToolAs(ada, 5, "get_sales_summary", { group: "customer" }),
    );
    expect(adaSummary.result.structuredContent?.summary).toEqual([
      { key: "Ada's Customer", total: "200.00" },
    ]);
    const graceSummary = await readReply(
      await callToolAs(grace, 6, "get_sales_summary", { group: "customer" }),
    );
    expect(graceSummary.result.structuredContent?.summary).toEqual([
      { key: "Grace's Customer", total: "400.00" },
    ]);

    // Grace cannot write against Ada's customer or product, and the error does not
    // leak Ada's names.
    const crossCustomer = errorText(
      await readReply(
        await callToolAs(grace, 7, "create_order", {
          customerId: "ada-only-customer",
          productIds: ["laptop-pro"],
          quantities: [1],
        }),
      ),
    );
    expect(crossCustomer).toContain("not found or does not belong to your organization");
    expect(crossCustomer).not.toContain("Ada Exclusive Customer");

    const crossProduct = errorText(
      await readReply(
        await callToolAs(grace, 8, "create_order", {
          customerId: "cust-1",
          productIds: ["ada-only-product"],
          quantities: [1],
        }),
      ),
    );
    expect(crossProduct).toContain("Products not found or not in your organization");
    expect(crossProduct).not.toContain("Ada Exclusive Product");

    // Neither failed write changed Grace's order list.
    const graceListAfter = await readReply(await callToolAs(grace, 9, "list_orders", { limit: 50 }));
    expect((graceListAfter.result.structuredContent?.orders as OrderSummary[]).map((o) => o.orderId)).toEqual([
      graceOrder.orderId,
    ]);
  });

  it("identical 'not found' errors for missing row vs. other-company row", async () => {
    await seedCompany(pool, ada, {
      categoryId: "cat-1",
      categoryName: "Ada Category",
      customerId: "ada-customer",
      customerName: "Ada Customer",
      customerEmail: "customer@ada.example",
      customerCity: "Lahore",
      productId: "ada-product",
      productName: "Ada Product",
      unitPrice: "100.00",
    });
    await seedCompany(pool, grace, {
      categoryId: "cat-1",
      categoryName: "Grace Category",
      customerId: "grace-customer",
      customerName: "Grace Customer",
      customerEmail: "customer@grace.example",
      customerCity: "Karachi",
      productId: "grace-product",
      productName: "Grace Product",
      unitPrice: "200.00",
    });

    // Customer lookup: a missing customer and another company's customer must produce
    // the same error text (after substituting the ID), so existence is not disclosed.
    const missingCustomer = errorText(
      await readReply(
        await callToolAs(grace, 1, "create_order", {
          customerId: "missing-customer",
          productIds: ["grace-product"],
          quantities: [1],
        }),
      ),
    );
    const otherCompanyCustomer = errorText(
      await readReply(
        await callToolAs(grace, 2, "create_order", {
          customerId: "ada-customer",
          productIds: ["grace-product"],
          quantities: [1],
        }),
      ),
    );
    expect(missingCustomer.toLowerCase()).toContain("not found");
    expect(otherCompanyCustomer.toLowerCase()).toContain("not found");
    expect(normalizeId(missingCustomer, "missing-customer")).toBe(
      normalizeId(otherCompanyCustomer, "ada-customer"),
    );
    expect(otherCompanyCustomer).not.toContain("Ada Customer");

    // Product lookup: the same rule for a missing product vs. another company's product.
    const missingProduct = errorText(
      await readReply(
        await callToolAs(grace, 3, "create_order", {
          customerId: "grace-customer",
          productIds: ["missing-product"],
          quantities: [1],
        }),
      ),
    );
    const otherCompanyProduct = errorText(
      await readReply(
        await callToolAs(grace, 4, "create_order", {
          customerId: "grace-customer",
          productIds: ["ada-product"],
          quantities: [1],
        }),
      ),
    );
    expect(missingProduct.toLowerCase()).toContain("not found");
    expect(otherCompanyProduct.toLowerCase()).toContain("not found");
    expect(normalizeId(missingProduct, "missing-product")).toBe(
      normalizeId(otherCompanyProduct, "ada-product"),
    );
    expect(otherCompanyProduct).not.toContain("Ada Product");

    // None of the refused calls wrote a partial order or line item.
    const listAfter = await readReply(await callToolAs(grace, 5, "list_orders", { limit: 50 }));
    expect(listAfter.result.structuredContent?.orders).toEqual([]);
    expect(listAfter.result.content[0].text).toContain("You have no orders yet");
  });

  it("connector role has NOBYPASSRLS and neither role has TRUNCATE privileges", async () => {
    // Verify the actual database role settings, not just tool behavior.
    const roles = await pool.query<{ rolname: string; rolbypassrls: boolean; rolsuper: boolean }>(
      `SELECT rolname, rolbypassrls, rolsuper
       FROM pg_roles
       WHERE rolname IN ('connector_no_bypassrls', 'db_owner')
       ORDER BY rolname`,
    );
    expect(roles.rows.map((r) => r.rolname)).toEqual(["connector_no_bypassrls", "db_owner"]);
    for (const role of roles.rows) {
      expect(role.rolbypassrls).toBe(false);
      expect(role.rolsuper).toBe(false);
    }

    // RLS is both enabled and forced on every business table, so table owners cannot
    // skip the policies either.
    const tables = await pool.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])
       ORDER BY c.relname`,
      [BUSINESS_TABLES],
    );
    expect(tables.rows.map((r) => r.relname)).toEqual(BUSINESS_TABLES);
    for (const table of tables.rows) {
      expect(table.relrowsecurity).toBe(true);
      expect(table.relforcerowsecurity).toBe(true);
    }

    // One policy per table, with both USING and WITH CHECK bound to app.tenant_id.
    // More than one permissive policy would be ORed, and WITH CHECK (true) would let a
    // caller insert rows for another company.
    const policies = await pool.query<{
      tablename: string;
      cmd: string;
      qual: string | null;
      with_check: string | null;
    }>(
      `SELECT tablename, cmd, qual, with_check
       FROM pg_policies
       WHERE schemaname = 'public' AND tablename = ANY($1::text[])
       ORDER BY tablename, policyname`,
      [BUSINESS_TABLES],
    );
    expect(policies.rows.map((p) => p.tablename)).toEqual(BUSINESS_TABLES);
    for (const policy of policies.rows) {
      expect(policy.cmd).toBe("ALL");
      expect(policy.qual).toContain("app.tenant_id");
      expect(policy.with_check).toContain("app.tenant_id");
      expect(policy.with_check).not.toBe("true");
    }

    // Neither role may TRUNCATE: RLS does not apply to TRUNCATE.
    const privileges = await pool.query<{ role: string; tbl: string; can_truncate: boolean }>(
      `SELECT r.role, t.tbl,
              has_table_privilege(r.role, format('public.%I', t.tbl), 'TRUNCATE') AS can_truncate
       FROM unnest($1::text[]) AS r(role), unnest($2::text[]) AS t(tbl)
       ORDER BY r.role, t.tbl`,
      [["connector_no_bypassrls", "db_owner"], BUSINESS_TABLES],
    );
    expect(privileges.rows).toHaveLength(10);
    for (const row of privileges.rows) {
      expect(row.can_truncate, `${row.role} must not TRUNCATE ${row.tbl}`).toBe(false);
    }

    // With no tenant set, the connector role sees none of a company's rows; inside
    // forTenant it sees that company's rows and nothing from the other company.
    await seedCompany(pool, ada, {
      categoryId: "cat-1",
      categoryName: "Ada Category",
      customerId: "ada-customer",
      customerName: "Ada Customer",
      customerEmail: "customer@ada.example",
      customerCity: "Lahore",
      productId: "ada-product",
      productName: "Ada Product",
      unitPrice: "100.00",
    });
    const withoutTenant = await pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM public.customers",
    );
    expect(withoutTenant.rows[0].count).toBe(0);

    const adaCount = await forTenant(pool, tenantOf(ada), async (client) => {
      const result = await client.query<{ count: number }>("SELECT count(*)::int AS count FROM public.customers");
      return result.rows[0].count;
    });
    expect(adaCount).toBe(1);

    const graceCount = await forTenant(pool, tenantOf(grace), async (client) => {
      const result = await client.query<{ count: number }>("SELECT count(*)::int AS count FROM public.customers");
      return result.rows[0].count;
    });
    expect(graceCount).toBe(0);
  });
});
