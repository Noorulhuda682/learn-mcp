import { env } from "cloudflare:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createTenantRouter } from "../src/tenant/router";
import {
  DENY_ALL_CSP,
  ORDERS_TABLE_URI,
  WIDGETS,
} from "../src/ui/resources";
import {
  classifyToolResult,
  parseOrdersData,
  type OrdersData,
} from "../widgets/orders-table/data";
import { OrdersTableView } from "../widgets/orders-table/OrdersTableView";
import {
  callToolAs,
  listResources,
  listTools,
  readReply,
  readResourceAs,
  signInNewUser,
  type TestUser,
  type ToolReply,
} from "./helpers";
import { seedSalesData, tenantOf } from "./tenancy/fixtures";

const db = createTenantRouter(env);
const MCP_APP_MIME = "text/html;profile=mcp-app";

type OrderSummary = {
  orderId: string;
  orderDate: string;
  customerId: string;
  customerName: string;
  customerCity: string;
  total: string;
  productIds: string[];
  productNames: string[];
};

type CreatedOrder = {
  orderId: string;
  total: string;
};

function createdOrder(reply: ToolReply): CreatedOrder {
  expect(reply.result.isError).toBeUndefined();
  return reply.result.structuredContent as unknown as CreatedOrder;
}

async function seedCompany(user: TestUser, prefix: string): Promise<void> {
  await seedSalesData(db, tenantOf(user), {
    categoryId: `${prefix}-cat`,
    categoryName: `${prefix} Category`,
    customerId: `${prefix}-customer`,
    customerName: `${prefix} Customer`,
    customerEmail: `${prefix}@example.com`,
    customerCity: `${prefix} City`,
    productId: `${prefix}-product`,
    productName: `${prefix} Product`,
    unitPrice: "10.00",
  });
}

describe("list_orders and the OrdersTable widget", () => {
  it("links list_orders to the ui:// OrdersTable resource with read-only metadata", async () => {
    const toolsBody = (await (await listTools(1)).json()) as {
      result: {
        tools: {
          name: string;
          annotations?: Record<string, boolean>;
          _meta?: { ui?: { resourceUri?: string } };
        }[];
      };
    };
    const tool = toolsBody.result.tools.find((entry) => entry.name === "list_orders");
    expect(tool).toBeDefined();
    expect(tool?._meta?.ui?.resourceUri).toBe(ORDERS_TABLE_URI);
    expect(tool?.annotations?.readOnlyHint).toBe(true);
    expect(tool?.annotations?.openWorldHint).toBe(false);

    const resourcesBody = (await (await listResources(2)).json()) as {
      result: {
        resources: {
          uri: string;
          name: string;
          mimeType?: string;
          _meta?: { ui?: { csp?: unknown } };
        }[];
      };
    };
    const resource = resourcesBody.result.resources.find(
      (entry) => entry.uri === ORDERS_TABLE_URI,
    );
    expect(resource).toBeDefined();
    expect(resource?.name).toBe(WIDGETS.ordersTable.name);
    expect(resource?.mimeType).toBe(MCP_APP_MIME);
    expect(resource?._meta?.ui?.csp).toEqual(DENY_ALL_CSP);
  });

  it("serves the built OrdersTable HTML from its linked resource URI", async () => {
    const user = await signInNewUser();
    const response = await readResourceAs(user, 3, ORDERS_TABLE_URI);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      error?: unknown;
      result?: {
        contents: {
          uri: string;
          mimeType: string;
          text: string;
          _meta?: { ui?: { csp?: unknown } };
        }[];
      };
    };
    expect(body.error).toBeUndefined();
    const content = body.result?.contents[0];
    expect(content?.uri).toBe(ORDERS_TABLE_URI);
    expect(content?.mimeType).toBe(MCP_APP_MIME);
    expect(content?.text).toBe(WIDGETS.ordersTable.html);
    expect(content?._meta?.ui?.csp).toEqual(DENY_ALL_CSP);
  });

  it("returns only the caller's company orders, with a text summary and structured data", async () => {
    const ada = await signInNewUser();
    const grace = await signInNewUser();
    await seedCompany(ada, "Ada");
    await seedCompany(grace, "Grace");

    const adaOrder = createdOrder(
      await readReply(
        await callToolAs(ada, 10, "create_order", {
          customerId: "Ada-customer",
          productIds: ["Ada-product"],
          quantities: [2],
        }),
      ),
    );
    const graceOrder = createdOrder(
      await readReply(
        await callToolAs(grace, 11, "create_order", {
          customerId: "Grace-customer",
          productIds: ["Grace-product"],
          quantities: [3],
        }),
      ),
    );
    expect(adaOrder.orderId).not.toBe(graceOrder.orderId);

    const adaReply = await readReply(
      await callToolAs(ada, 12, "list_orders", { limit: 50 }),
    );
    expect(adaReply.result.isError).toBeUndefined();
    const adaOrders = adaReply.result.structuredContent?.orders as OrderSummary[];
    expect(adaOrders.map((order) => order.orderId)).toEqual([adaOrder.orderId]);
    expect(adaOrders[0]).toMatchObject({
      customerId: "Ada-customer",
      customerName: "Ada Customer",
      customerCity: "Ada City",
      total: "20.00",
      productIds: ["Ada-product"],
      productNames: ["Ada Product"],
    });
    expect(adaReply.result.structuredContent).toMatchObject({
      count: 1,
      hasMore: false,
    });
    const adaText = adaReply.result.content[0].text;
    expect(adaText).toContain(adaOrder.orderId);
    expect(adaText).toContain("Ada Customer");
    expect(adaText).toContain("$20.00");
    expect(JSON.stringify(adaReply.result)).not.toContain(graceOrder.orderId);
    expect(JSON.stringify(adaReply.result)).not.toContain("Grace Customer");

    const graceReply = await readReply(
      await callToolAs(grace, 13, "list_orders", { limit: 50 }),
    );
    expect(graceReply.result.isError).toBeUndefined();
    const graceOrders = graceReply.result.structuredContent?.orders as OrderSummary[];
    expect(graceOrders.map((order) => order.orderId)).toEqual([graceOrder.orderId]);
    expect(graceOrders[0]?.customerName).toBe("Grace Customer");
    expect(graceReply.result.structuredContent).toMatchObject({
      count: 1,
      hasMore: false,
    });
    expect(JSON.stringify(graceReply.result)).not.toContain(adaOrder.orderId);
    expect(JSON.stringify(graceReply.result)).not.toContain("Ada Customer");

    // Filtering by the other company's customer returns no rows and leaks no names.
    const crossFilter = await readReply(
      await callToolAs(ada, 14, "list_orders", {
        limit: 50,
        customerId: "Grace-customer",
      }),
    );
    expect(crossFilter.result.isError).toBeUndefined();
    expect(crossFilter.result.structuredContent?.orders).toEqual([]);
    expect(crossFilter.result.structuredContent).toMatchObject({
      count: 0,
      hasMore: false,
    });
    expect(JSON.stringify(crossFilter.result)).not.toContain(graceOrder.orderId);
    expect(JSON.stringify(crossFilter.result)).not.toContain("Grace Customer");
  });

  it("paginates with an opaque cursor and returns a recoverable error for a bad cursor", async () => {
    const user = await signInNewUser();
    await seedCompany(user, "Page");

    const dates = ["2026-01-01", "2026-01-02", "2026-01-03"];
    for (const [index, orderDate] of dates.entries()) {
      const created = await readReply(
        await callToolAs(user, 20 + index, "create_order", {
          customerId: "Page-customer",
          productIds: ["Page-product"],
          quantities: [1],
          orderDate,
        }),
      );
      expect(created.result.isError).toBeUndefined();
    }

    const first = await readReply(
      await callToolAs(user, 30, "list_orders", { limit: 2 }),
    );
    expect(first.result.isError).toBeUndefined();
    expect(first.result.structuredContent).toMatchObject({ count: 2, hasMore: true });
    const firstOrders = first.result.structuredContent?.orders as OrderSummary[];
    expect(firstOrders.map((order) => order.orderDate)).toEqual([
      "2026-01-03",
      "2026-01-02",
    ]);
    const cursor = first.result.structuredContent?.nextCursor as string;
    expect(typeof cursor).toBe("string");
    expect(first.result.content[0].text).toContain(`Next page cursor: ${cursor}`);

    const second = await readReply(
      await callToolAs(user, 31, "list_orders", { limit: 2, cursor }),
    );
    expect(second.result.isError).toBeUndefined();
    expect(second.result.structuredContent).toMatchObject({ count: 1, hasMore: false });
    expect(second.result.structuredContent?.nextCursor).toBeUndefined();
    const secondOrders = second.result.structuredContent?.orders as OrderSummary[];
    expect(secondOrders.map((order) => order.orderDate)).toEqual(["2026-01-01"]);

    const badCursor = await readReply(
      await callToolAs(user, 32, "list_orders", { limit: 2, cursor: "not-a-valid-cursor" }),
    );
    expect(badCursor.result.isError).toBe(true);
    expect(badCursor.result.content[0].text).toContain("cursor is not valid");
  });
});

describe("OrdersTable widget rendering", () => {
  const populatedData: OrdersData = {
    orders: [
      {
        orderId: "order-1",
        orderDate: "2026-01-02",
        customerId: "cust-1",
        customerName: "<img src=x onerror=alert(1)>",
        customerCity: "<b>Lahore</b>",
        total: "20.00",
        productIds: ["prod-1"],
        productNames: ["<script>alert(1)</script>"],
      },
    ],
    count: 1,
    hasMore: false,
  };

  it("renders loading, empty, error and populated states", () => {
    const loading = renderToStaticMarkup(
      createElement(OrdersTableView, { state: { status: "loading" } }),
    );
    expect(loading).toContain("Loading orders");

    const empty = renderToStaticMarkup(
      createElement(OrdersTableView, {
        state: { status: "ready", data: { orders: [], count: 0, hasMore: false } },
      }),
    );
    expect(empty).toContain("No orders to show yet.");

    const failure = renderToStaticMarkup(
      createElement(OrdersTableView, {
        state: { status: "error", message: "The database is unavailable." },
      }),
    );
    expect(failure).toContain('role="alert"');
    expect(failure).toContain("The database is unavailable.");

    const populated = renderToStaticMarkup(
      createElement(OrdersTableView, {
        state: { status: "ready", data: populatedData },
      }),
    );
    expect(populated).toContain("order-1");
    expect(populated).toContain("2026-01-02");
    expect(populated).toContain("$20.00");
  });

  it("renders untrusted order fields as escaped text, never as HTML", () => {
    const populated = renderToStaticMarkup(
      createElement(OrdersTableView, {
        state: { status: "ready", data: populatedData },
      }),
    );
    expect(populated).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(populated).not.toContain("<img src=x");
    expect(populated).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(populated).not.toContain("<script>alert(1)</script>");
  });

  it("classifies tool results and rejects malformed structured data", () => {
    expect(
      classifyToolResult({
        structuredContent: {
          orders: populatedData.orders,
          count: 1,
          hasMore: false,
        },
      }),
    ).toEqual({ status: "ready", data: populatedData });

    expect(
      classifyToolResult({
        isError: true,
        content: [{ type: "text", text: "list_orders failed." }],
      }),
    ).toEqual({ status: "error", message: "list_orders failed." });

    expect(classifyToolResult({ structuredContent: { orders: "not-an-array" } })).toEqual({
      status: "error",
      message: "The orders result did not include the expected order data.",
    });

    expect(
      parseOrdersData({ orders: [], count: 99, hasMore: false }),
    ).toEqual({ orders: [], count: 0, hasMore: false });
  });
});
