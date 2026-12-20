import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { createTenantRouter } from "../../src/tenant/router";
import { resolveTenant } from "../../src/tenant/tenant";
import {
  callToolAs,
  listTools,
  readReply,
  readResourceAs,
  signInNewUser,
  type TestUser,
  type ToolReply,
} from "../helpers";
import { markEnterprise, seedSalesData, tenantOf } from "./fixtures";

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
};

function orderOf(reply: ToolReply): CreatedOrder {
  expect(reply.result.isError).toBeUndefined();
  return reply.result.structuredContent as unknown as CreatedOrder;
}

function errorText(reply: ToolReply): string {
  expect(reply.result.isError).toBe(true);
  return reply.result.content[0].text;
}

const db = createTenantRouter(env);

async function signInPair(): Promise<{ shared: TestUser; enterprise: TestUser }> {
  const shared = await signInNewUser();
  const enterprise = await signInNewUser();
  await markEnterprise(enterprise.orgId);
  return { shared, enterprise };
}

async function seedPair(shared: TestUser, enterprise: TestUser): Promise<void> {
  await seedSalesData(db, tenantOf(shared, "admin", "shared"), {
    categoryId: "cat_shared",
    categoryName: "Shared Category",
    customerId: "cust_shared",
    customerName: "Shared Customer",
    customerEmail: "shared-customer@example.com",
    customerCity: "Lahore",
    productId: "prod_shared",
    productName: "Shared Widget",
    unitPrice: "10.00",
  });
  await seedSalesData(db, tenantOf(enterprise, "admin", "enterprise"), {
    categoryId: "cat_enterprise",
    categoryName: "Enterprise Category",
    customerId: "cust_enterprise",
    customerName: "Enterprise Customer",
    customerEmail: "enterprise-customer@example.com",
    customerCity: "Karachi",
    productId: "prod_enterprise",
    productName: "Enterprise Widget",
    unitPrice: "25.00",
  });
}

describe("cross-tenant isolation: shared-tier and dedicated-tier companies", () => {
  let shared: TestUser;
  let enterprise: TestUser;

  beforeEach(async () => {
    ({ shared, enterprise } = await signInPair());
    await seedPair(shared, enterprise);
  });

  it("keeps orders and sales summaries inside each company across both tiers", async () => {
    const sharedOrder = orderOf(
      await readReply(
        await callToolAs(shared, 1, "create_order", {
          customerId: "cust_shared",
          productIds: ["prod_shared"],
          quantities: [2],
        }),
      ),
    );
    const enterpriseOrder = orderOf(
      await readReply(
        await callToolAs(enterprise, 2, "create_order", {
          customerId: "cust_enterprise",
          productIds: ["prod_enterprise"],
          quantities: [3],
        }),
      ),
    );
    expect(sharedOrder.total).toBe("20.00");
    expect(enterpriseOrder.total).toBe("75.00");
    expect(sharedOrder.orderId).not.toBe(enterpriseOrder.orderId);

    const sharedList = await readReply(await callToolAs(shared, 3, "list_orders", { limit: 50 }));
    expect(sharedList.result.isError).toBeUndefined();
    const sharedOrders = sharedList.result.structuredContent?.orders as OrderSummary[];
    expect(sharedOrders.map((o) => o.orderId)).toEqual([sharedOrder.orderId]);
    expect(sharedOrders[0]?.customerName).toBe("Shared Customer");
    expect(JSON.stringify(sharedList.result)).not.toContain(enterpriseOrder.orderId);
    expect(JSON.stringify(sharedList.result)).not.toContain("Enterprise Customer");

    const enterpriseList = await readReply(
      await callToolAs(enterprise, 4, "list_orders", { limit: 50 }),
    );
    expect(enterpriseList.result.isError).toBeUndefined();
    const enterpriseOrders = enterpriseList.result.structuredContent?.orders as OrderSummary[];
    expect(enterpriseOrders.map((o) => o.orderId)).toEqual([enterpriseOrder.orderId]);
    expect(enterpriseOrders[0]?.customerName).toBe("Enterprise Customer");
    expect(JSON.stringify(enterpriseList.result)).not.toContain(sharedOrder.orderId);
    expect(JSON.stringify(enterpriseList.result)).not.toContain("Shared Customer");

    const sharedSummary = await readReply(
      await callToolAs(shared, 5, "get_sales_summary", { group: "customer" }),
    );
    expect(sharedSummary.result.structuredContent?.summary).toEqual([
      { key: "Shared Customer", total: "20.00" },
    ]);
    const enterpriseSummary = await readReply(
      await callToolAs(enterprise, 6, "get_sales_summary", { group: "customer" }),
    );
    expect(enterpriseSummary.result.structuredContent?.summary).toEqual([
      { key: "Enterprise Customer", total: "75.00" },
    ]);

    // A guessed order ID from the other company is not found, even in the
    // company's own routed database.
    const sharedRows = await db.withTenant(
      tenantOf(shared, "admin", "shared"),
      async (client) => {
        const result = await client.query<{ order_id: string }>(
          "SELECT order_id FROM public.orders WHERE order_id = $1",
          [enterpriseOrder.orderId],
        );
        return result.rows;
      },
    );
    expect(sharedRows).toEqual([]);
    const enterpriseRows = await db.withTenant(
      tenantOf(enterprise, "admin", "enterprise"),
      async (client) => {
        const result = await client.query<{ order_id: string }>(
          "SELECT order_id FROM public.orders WHERE order_id = $1",
          [sharedOrder.orderId],
        );
        return result.rows;
      },
    );
    expect(enterpriseRows).toEqual([]);

    // A filter naming the other company's customer returns nothing.
    const crossFilter = await readReply(
      await callToolAs(shared, 7, "list_orders", {
        limit: 50,
        customerId: "cust_enterprise",
      }),
    );
    expect(crossFilter.result.structuredContent?.orders).toEqual([]);

    // A cross-company write is refused and reveals no names.
    const crossWrite = errorText(
      await readReply(
        await callToolAs(enterprise, 8, "create_order", {
          customerId: "cust_shared",
          productIds: ["prod_enterprise"],
          quantities: [1],
        }),
      ),
    );
    expect(crossWrite).toContain("not found or does not belong to your organization");
    expect(crossWrite).not.toContain("Shared Customer");
  });

  it("blocks a WHERE-less query and an explicit other-company filter under RLS", async () => {
    const sharedOrder = orderOf(
      await readReply(
        await callToolAs(shared, 1, "create_order", {
          customerId: "cust_shared",
          productIds: ["prod_shared"],
          quantities: [1],
        }),
      ),
    );
    const enterpriseOrder = orderOf(
      await readReply(
        await callToolAs(enterprise, 2, "create_order", {
          customerId: "cust_enterprise",
          productIds: ["prod_enterprise"],
          quantities: [1],
        }),
      ),
    );

    for (const [tenant, ownOrder, otherOrg, otherOrder] of [
      [tenantOf(shared, "admin", "shared"), sharedOrder, enterprise.orgId, enterpriseOrder],
      [
        tenantOf(enterprise, "admin", "enterprise"),
        enterpriseOrder,
        shared.orgId,
        sharedOrder,
      ],
    ] as const) {
      // No WHERE clause at all: RLS must still return only this company's rows.
      const withoutWhere = await db.withTenant(tenant, async (client) => {
        const result = await client.query<{ order_id: string; org_id: string }>(
          "SELECT order_id, org_id FROM public.orders",
        );
        return result.rows;
      });
      expect(withoutWhere).toEqual([{ order_id: ownOrder.orderId, org_id: tenant.orgId }]);

      // An explicit WHERE naming the other company still returns zero rows.
      const crossWhere = await db.withTenant(tenant, async (client) => {
        const result = await client.query<{ order_id: string }>(
          "SELECT order_id FROM public.orders WHERE org_id = $1",
          [otherOrg],
        );
        return result.rows;
      });
      expect(crossWhere).toEqual([]);
      expect(JSON.stringify(withoutWhere)).not.toContain(otherOrder.orderId);
    }
  });

  it("keeps notes, their resource URIs and KV keys inside each company", async () => {
    const created = await readReply(
      await callToolAs(shared, 1, "create_note", {
        title: "Shared note",
        body: "Only the shared company may read this.",
      }),
    );
    const note = created.result.structuredContent?.note as { id: string };

    // The note lives under the shared company's KV key, not the enterprise company's.
    const raw = await env.learn_mcp_step_07_notes.get(
      `org:${shared.orgId}:user:${shared.userId}:note:${note.id}`,
      "text",
    );
    expect(raw).not.toBeNull();
    expect(
      await env.learn_mcp_step_07_notes.get(
        `org:${enterprise.orgId}:user:${enterprise.userId}:note:${note.id}`,
      ),
    ).toBeNull();

    // The enterprise company cannot list, get, delete or read the note URI.
    const enterpriseList = await readReply(
      await callToolAs(enterprise, 2, "list_notes", { limit: 50 }),
    );
    const enterpriseIds = (
      enterpriseList.result.structuredContent?.notes as { id: string }[]
    ).map((n) => n.id);
    expect(enterpriseIds).not.toContain(note.id);

    expect(
      errorText(await readReply(await callToolAs(enterprise, 3, "get_note", { id: note.id }))),
    ).toContain("No note has the ID");
    expect(
      errorText(
        await readReply(await callToolAs(enterprise, 4, "delete_note", { id: note.id })),
      ),
    ).toContain("nothing was deleted");

    const resourceReply = await readResourceAs(enterprise, 5, `note://${note.id}`);
    const resourceBody = (await resourceReply.json()) as {
      error?: { code: number };
      result?: unknown;
    };
    expect(resourceBody.error?.code).toBe(-32602);
    expect(resourceBody.result).toBeUndefined();

    // The sharing company still has its note.
    const stillThere = await readReply(await callToolAs(shared, 6, "get_note", { id: note.id }));
    expect(stillThere.result.isError).toBeUndefined();
  });

  it("never lets a tool argument or a token switch a caller to a company they do not belong to", async () => {
    const order = orderOf(
      await readReply(
        await callToolAs(shared, 1, "create_order", {
          customerId: "cust_shared",
          productIds: ["prod_shared"],
          quantities: [1],
        }),
      ),
    );

    // Extra company/user fields are ignored; the call still acts for the token's company.
    const withCompanyArgs = await readReply(
      await callToolAs(shared, 2, "list_orders", {
        limit: 50,
        orgId: enterprise.orgId,
        org_id: enterprise.orgId,
        companyId: enterprise.orgId,
        userId: enterprise.userId,
      }),
    );
    const orders = withCompanyArgs.result.structuredContent?.orders as OrderSummary[];
    expect(orders.map((o) => o.orderId)).toEqual([order.orderId]);
    expect(JSON.stringify(withCompanyArgs.result)).not.toContain(enterprise.orgId);

    const companiesReply = await readReply(
      await callToolAs(shared, 3, "list_my_companies", {}),
    );
    const companies = companiesReply.result.structuredContent?.companies as {
      id: string;
      active: boolean;
    }[];
    expect(companies.map((c) => c.id)).toEqual([shared.orgId]);
    expect(companies.some((c) => c.id === enterprise.orgId)).toBe(false);

    // Otherwise this same user may belong to another company later, but this token's
    // claims cannot resolve to the enterprise company now.
    expect(
      await resolveTenant(env.AUTH_DB!, { sub: shared.userId, orgId: enterprise.orgId }),
    ).toBeNull();

    // No tool accepts a company or user ID in its input schema.
    const list = (await (await listTools(4)).json()) as {
      result: { tools: { name: string; inputSchema?: { properties?: Record<string, unknown> } }[] };
    };
    for (const tool of list.result.tools) {
      const keys = Object.keys(tool.inputSchema?.properties ?? {});
      for (const forbidden of ["orgId", "org_id", "companyId", "organizationId", "userId", "user_id"]) {
        expect(keys, `${tool.name} must not accept ${forbidden}`).not.toContain(forbidden);
      }
    }
  });

  it("blocks the next call after an admin removes a member, on both tiers", async () => {
    let id = 1;
    for (const admin of [shared, enterprise]) {
      const member = await signInNewUser({ joinCompany: admin.orgId });

      const before = await callToolAs(member, id++, "list_orders", { limit: 5 });
      expect(before.status).toBe(200);

      const removed = await readReply(
        await callToolAs(admin, id++, "remove_member", { email: member.email }),
      );
      expect(removed.result.isError).toBeUndefined();
      expect(removed.result.structuredContent).toEqual({ email: member.email });

      // The existing token is now refused at /mcp before any tool runs.
      const after = await callToolAs(member, id++, "list_orders", { limit: 5 });
      expect(after.status).toBe(403);
      const body = (await after.json()) as { error: string };
      expect(body.error).toBe("forbidden");

      // Read-only tool calls with the old token are refused too.
      const notes = await callToolAs(member, id++, "list_notes", { limit: 5 });
      expect(notes.status).toBe(403);

      // The membership really is gone from D1.
      const row = await env.AUTH_DB!.prepare(
        'SELECT "role" FROM "member" WHERE "organizationId" = ? AND "userId" = ?',
      )
        .bind(admin.orgId, member.userId)
        .first();
      expect(row).toBeNull();
    }

    // Removing the same member again is refused with a clear error, not a silent success.
    const member = await signInNewUser({ joinCompany: shared.orgId });
    await readReply(await callToolAs(shared, id++, "remove_member", { email: member.email }));
    const again = await readReply(
      await callToolAs(shared, id++, "remove_member", { email: member.email }),
    );
    expect(errorText(again)).toContain("No member with that email address");
  });
});
