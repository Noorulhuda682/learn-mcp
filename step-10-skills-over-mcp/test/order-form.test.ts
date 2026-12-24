import { env } from "cloudflare:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createTenantRouter } from "../src/tenant/router";
import { DENY_ALL_CSP, ORDER_FORM_URI, WIDGETS } from "../src/ui/resources";
import {
  classifyToolResult,
  createEmptyOrderDraft,
  draftFromToolInput,
  parseCreatedOrder,
  submitOrder,
  validateOrderDraft,
  type OrderFormDraft,
  type OrderFormState,
  type OrderToolCaller,
} from "../widgets/order-form/data";
import { OrderFormView } from "../widgets/order-form/OrderFormView";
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
import { errorText, seedSalesData, tenantOf } from "./tenancy/fixtures";

const db = createTenantRouter(env);
const MCP_APP_MIME = "text/html;profile=mcp-app";

function createdOrder(
  reply: ToolReply,
): {
  orderId: string;
  customerId: string;
  total: string;
  items: { productId: string; quantity: number; unitPrice: string }[];
} {
  expect(reply.result.isError).toBeUndefined();
  return reply.result.structuredContent as unknown as {
    orderId: string;
    customerId: string;
    total: string;
    items: { productId: string; quantity: number; unitPrice: string }[];
  };
}

async function seedCompany(
  user: TestUser,
  prefix: string,
  unitPrice = "10.00",
): Promise<void> {
  await seedSalesData(db, tenantOf(user), {
    categoryId: `${prefix}-cat`,
    categoryName: `${prefix} Category`,
    customerId: `${prefix}-customer`,
    customerName: `${prefix} Customer`,
    customerEmail: `${prefix.toLowerCase()}@example.com`,
    customerCity: `${prefix} City`,
    productId: `${prefix}-product`,
    productName: `${prefix} Product`,
    unitPrice,
  });
}

const VALID_DRAFT: OrderFormDraft = {
  customerId: "cust-1",
  orderDate: "2026-01-31",
  items: [
    { productId: "prod-1", quantity: "2" },
    { productId: "prod-2", quantity: "1" },
  ],
};

const VALID_ORDER = {
  orderId: "order-123",
  customerId: "cust-1",
  total: "30.00",
  items: [
    { productId: "prod-1", quantity: 2, unitPrice: "10.00" },
    { productId: "prod-2", quantity: 1, unitPrice: "10.00" },
  ],
};

describe("create_order and the OrderForm widget", () => {
  it("links create_order to the ui:// OrderForm resource with destructive write metadata", async () => {
    const toolsBody = (await (await listTools(1)).json()) as {
      result: {
        tools: {
          name: string;
          annotations?: Record<string, boolean>;
          _meta?: { ui?: { resourceUri?: string } };
        }[];
      };
    };
    const tool = toolsBody.result.tools.find((entry) => entry.name === "create_order");
    expect(tool).toBeDefined();
    expect(tool?._meta?.ui?.resourceUri).toBe(ORDER_FORM_URI);
    expect(tool?.annotations?.readOnlyHint).toBe(false);
    expect(tool?.annotations?.destructiveHint).toBe(true);
    expect(tool?.annotations?.idempotentHint).toBe(false);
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
      (entry) => entry.uri === ORDER_FORM_URI,
    );
    expect(resource).toBeDefined();
    expect(resource?.name).toBe(WIDGETS.orderForm.name);
    expect(resource?.mimeType).toBe(MCP_APP_MIME);
    expect(resource?._meta?.ui?.csp).toEqual(DENY_ALL_CSP);

    const user = await signInNewUser();
    const response = await readResourceAs(user, 3, ORDER_FORM_URI);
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
    expect(content?.uri).toBe(ORDER_FORM_URI);
    expect(content?.mimeType).toBe(MCP_APP_MIME);
    expect(content?.text).toBe(WIDGETS.orderForm.html);
    expect(content?._meta?.ui?.csp).toEqual(DENY_ALL_CSP);
  });

  it("creates orders only for the caller's company and rejects another company's customer or product", async () => {
    const ada = await signInNewUser();
    const grace = await signInNewUser();
    await seedCompany(ada, "Ada");
    await seedCompany(grace, "Grace", "20.00");

    const adaReply = await readReply(
      await callToolAs(ada, 1, "create_order", {
        customerId: "Ada-customer",
        productIds: ["Ada-product"],
        quantities: [2],
      }),
    );
    const adaOrder = createdOrder(adaReply);
    expect(adaOrder.customerId).toBe("Ada-customer");
    expect(adaOrder.total).toBe("20.00");
    expect(adaOrder.items).toEqual([
      { productId: "Ada-product", quantity: 2, unitPrice: "10.00" },
    ]);
    expect(adaReply.result.content[0].text).toContain(adaOrder.orderId);
    expect(adaReply.result.content[0].text).toContain("Ada Customer");
    expect(adaReply.result.content[0].text).toContain("$20.00");

    // Extra company fields are ignored: the verified tenant still decides the company.
    const graceReply = await readReply(
      await callToolAs(grace, 2, "create_order", {
        customerId: "Grace-customer",
        productIds: ["Grace-product"],
        quantities: [3],
        orgId: ada.orgId,
        org_id: ada.orgId,
        companyId: ada.orgId,
      }),
    );
    const graceOrder = createdOrder(graceReply);
    expect(graceOrder.customerId).toBe("Grace-customer");
    expect(graceOrder.total).toBe("60.00");
    expect(graceOrder.items).toEqual([
      { productId: "Grace-product", quantity: 3, unitPrice: "20.00" },
    ]);
    expect(graceOrder.orderId).not.toBe(adaOrder.orderId);

    // Each company's order listing contains only its own order.
    const adaList = await readReply(await callToolAs(ada, 3, "list_orders", { limit: 50 }));
    const adaOrders = adaList.result.structuredContent?.orders as { orderId: string }[];
    expect(adaOrders.map((order) => order.orderId)).toEqual([adaOrder.orderId]);
    expect(JSON.stringify(adaList.result)).not.toContain(graceOrder.orderId);
    expect(JSON.stringify(adaList.result)).not.toContain("Grace Customer");

    const graceList = await readReply(await callToolAs(grace, 4, "list_orders", { limit: 50 }));
    const graceOrders = graceList.result.structuredContent?.orders as { orderId: string }[];
    expect(graceOrders.map((order) => order.orderId)).toEqual([graceOrder.orderId]);
    expect(JSON.stringify(graceList.result)).not.toContain(adaOrder.orderId);
    expect(JSON.stringify(graceList.result)).not.toContain("Ada Customer");

    // Another company's customer or product is refused with a clear error and no leak.
    const crossCustomer = await readReply(
      await callToolAs(grace, 5, "create_order", {
        customerId: "Ada-customer",
        productIds: ["Grace-product"],
        quantities: [1],
      }),
    );
    expect(errorText(crossCustomer)).toContain(
      "Customer \"Ada-customer\" not found or does not belong to your organization.",
    );
    expect(errorText(crossCustomer)).not.toContain("Ada Customer");

    const crossProduct = await readReply(
      await callToolAs(grace, 6, "create_order", {
        customerId: "Grace-customer",
        productIds: ["Ada-product"],
        quantities: [1],
      }),
    );
    expect(errorText(crossProduct)).toContain(
      "Products not found or not in your organization: Ada-product.",
    );
    expect(errorText(crossProduct)).not.toContain("Ada Product");

    // Neither failed write added an order.
    const after = await readReply(await callToolAs(grace, 7, "list_orders", { limit: 50 }));
    expect(
      (after.result.structuredContent?.orders as { orderId: string }[]).map(
        (order) => order.orderId,
      ),
    ).toEqual([graceOrder.orderId]);
  });

  it("re-checks current membership and admin role before writing, refusing members, demoted admins and removed members", async () => {
    const admin = await signInNewUser();
    const member = await signInNewUser({ joinCompany: admin.orgId });
    await seedCompany(admin, "Role");

    // A plain member cannot create orders.
    const memberAttempt = await readReply(
      await callToolAs(member, 1, "create_order", {
        customerId: "Role-customer",
        productIds: ["Role-product"],
        quantities: [1],
      }),
    );
    expect(errorText(memberAttempt)).toMatch(/^403 Forbidden/);
    expect(errorText(memberAttempt)).toContain("company admins only");
    expect(memberAttempt.result.structuredContent).toBeUndefined();

    // An admin can create one order.
    const first = createdOrder(
      await readReply(
        await callToolAs(admin, 2, "create_order", {
          customerId: "Role-customer",
          productIds: ["Role-product"],
          quantities: [1],
        }),
      ),
    );

    // Demote the admin in D1. The next request resolves the current role as
    // member, and the tool's own live re-check refuses the order write.
    await env.AUTH_DB!.prepare(
      'UPDATE "member" SET "role" = ? WHERE "organizationId" = ? AND "userId" = ?',
    )
      .bind("member", admin.orgId, admin.userId)
      .run();
    const demotedAttempt = await readReply(
      await callToolAs(admin, 3, "create_order", {
        customerId: "Role-customer",
        productIds: ["Role-product"],
        quantities: [2],
      }),
    );
    expect(errorText(demotedAttempt)).toMatch(/^403 Forbidden/);
    expect(errorText(demotedAttempt)).toContain("company admins only");
    expect(demotedAttempt.result.structuredContent).toBeUndefined();

    // The refused writes left the first order as the only order.
    const afterDemotion = await readReply(
      await callToolAs(admin, 4, "list_orders", { limit: 50 }),
    );
    expect(
      (
        afterDemotion.result.structuredContent?.orders as { orderId: string }[]
      ).map((order) => order.orderId),
    ).toEqual([first.orderId]);

    // A removed member's old token is refused at /mcp before the tool runs.
    const secondAdmin = await signInNewUser();
    const removedMember = await signInNewUser({ joinCompany: secondAdmin.orgId });
    await seedCompany(secondAdmin, "Removed");
    const removed = await readReply(
      await callToolAs(secondAdmin, 5, "remove_member", { email: removedMember.email }),
    );
    expect(removed.result.isError).toBeUndefined();

    const removedAttempt = await callToolAs(removedMember, 6, "create_order", {
      customerId: "Removed-customer",
      productIds: ["Removed-product"],
      quantities: [1],
    });
    expect(removedAttempt.status).toBe(403);
    const removedBody = (await removedAttempt.json()) as { error: string };
    expect(removedBody.error).toBe("forbidden");

    const noOrders = await readReply(
      await callToolAs(secondAdmin, 7, "list_orders", { limit: 50 }),
    );
    expect(noOrders.result.structuredContent?.orders).toEqual([]);
    expect(noOrders.result.content[0].text).toContain("You have no orders yet");
  });
});

describe("OrderForm data and submit helpers", () => {
  it("submits valid drafts through callServerTool with create_order arguments only", async () => {
    const calls: unknown[] = [];
    const caller: OrderToolCaller = {
      async callServerTool(params) {
        calls.push(params);
        return { structuredContent: VALID_ORDER };
      },
    };

    const outcome = await submitOrder(caller, {
      customerId: "  cust-1  ",
      orderDate: " 2026-01-31 ",
      items: [
        { productId: " prod-1 ", quantity: " 2 " },
        { productId: "prod-2", quantity: "1" },
      ],
    });
    expect(outcome.status).toBe("success");
    if (outcome.status === "success") {
      expect(outcome.order).toEqual(VALID_ORDER);
      expect(outcome.message).toContain("order-123");
      expect(outcome.message).toContain("$30.00");
    }
    expect(calls).toEqual([
      {
        name: "create_order",
        arguments: {
          customerId: "cust-1",
          productIds: ["prod-1", "prod-2"],
          quantities: [2, 1],
          orderDate: "2026-01-31",
        },
      },
    ]);
    const sent = calls[0] as { name: string; arguments: Record<string, unknown> };
    expect(sent.name).toBe("create_order");
    expect(Object.keys(sent.arguments).sort()).toEqual([
      "customerId",
      "orderDate",
      "productIds",
      "quantities",
    ]);
  });

  it("omits an empty order date and turns tool errors, malformed data and transport failures into errors", async () => {
    const calls: unknown[] = [];
    const successCaller: OrderToolCaller = {
      async callServerTool(params) {
        calls.push(params);
        return { structuredContent: VALID_ORDER };
      },
    };
    const noDate = await submitOrder(successCaller, {
      customerId: "cust-1",
      orderDate: "",
      items: [{ productId: "prod-1", quantity: "2" }],
    });
    expect(noDate.status).toBe("success");
    expect(calls[0]).toEqual({
      name: "create_order",
      arguments: { customerId: "cust-1", productIds: ["prod-1"], quantities: [2] },
    });

    const toolErrorCaller: OrderToolCaller = {
      async callServerTool() {
        return {
          isError: true,
          content: [{ type: "text", text: "403 Forbidden: company admins only. <img src=x>" }],
        };
      },
    };
    const denied = await submitOrder(toolErrorCaller, VALID_DRAFT);
    expect(denied.status).toBe("error");
    if (denied.status === "error") {
      expect(denied.message).toContain("403 Forbidden");
      expect(denied.message).toContain("<img src=x>");
    }

    const malformedCaller: OrderToolCaller = {
      async callServerTool() {
        return { structuredContent: { orderId: 123, customerId: "cust-1" } };
      },
    };
    const malformed = await submitOrder(malformedCaller, VALID_DRAFT);
    expect(malformed).toEqual({
      status: "error",
      message: "The create_order result did not include the expected order data.",
    });

    const unreadableCaller: OrderToolCaller = {
      async callServerTool() {
        return "not an object" as unknown as { structuredContent?: unknown };
      },
    };
    expect(await submitOrder(unreadableCaller, VALID_DRAFT)).toEqual({
      status: "error",
      message: "The create_order result could not be read.",
    });

    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const throwingCaller: OrderToolCaller = {
        async callServerTool() {
          throw new Error("host disconnected");
        },
      };
      const failed = await submitOrder(throwingCaller, VALID_DRAFT);
      expect(failed).toEqual({
        status: "error",
        message:
          "Could not reach the host to create the order. Check your connection and try again.",
      });
    } finally {
      consoleError.mockRestore();
    }

    // Invalid drafts are rejected before any host call is made.
    let called = false;
    const untouchedCaller: OrderToolCaller = {
      async callServerTool() {
        called = true;
        return { structuredContent: VALID_ORDER };
      },
    };
    const invalid = await submitOrder(untouchedCaller, {
      customerId: "",
      orderDate: "",
      items: [{ productId: "prod-1", quantity: "1" }],
    });
    expect(invalid.status).toBe("error");
    expect(called).toBe(false);
  });

  it("validates form drafts and parses tool input and results defensively", () => {
    const valid = validateOrderDraft(VALID_DRAFT);
    expect(valid).toEqual({
      ok: true,
      args: {
        customerId: "cust-1",
        productIds: ["prod-1", "prod-2"],
        quantities: [2, 1],
        orderDate: "2026-01-31",
      },
    });

    const invalidCases: OrderFormDraft[] = [
      { customerId: " ", orderDate: "", items: [{ productId: "prod-1", quantity: "1" }] },
      { customerId: "c", orderDate: "", items: [] },
      {
        customerId: "c",
        orderDate: "",
        items: [{ productId: "", quantity: "1" }],
      },
      {
        customerId: "c",
        orderDate: "",
        items: [
          { productId: "prod-1", quantity: "1" },
          { productId: "prod-1", quantity: "2" },
        ],
      },
      { customerId: "c", orderDate: "", items: [{ productId: "prod-1", quantity: "0" }] },
      { customerId: "c", orderDate: "", items: [{ productId: "prod-1", quantity: "1.5" }] },
      { customerId: "c", orderDate: "", items: [{ productId: "prod-1", quantity: "abc" }] },
      { customerId: "c", orderDate: "01/31/2026", items: [{ productId: "prod-1", quantity: "1" }] },
      { customerId: "c", orderDate: "2026-02-30", items: [{ productId: "prod-1", quantity: "1" }] },
      {
        customerId: "c",
        orderDate: "",
        items: Array.from({ length: 11 }, (_, index) => ({
          productId: `prod-${index}`,
          quantity: "1",
        })),
      },
    ];
    for (const draft of invalidCases) {
      const result = validateOrderDraft(draft);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.message.length).toBeGreaterThan(0);
    }

    expect(
      draftFromToolInput({
        customerId: "cust-1",
        orderDate: "2026-01-31",
        productIds: ["prod-1", "prod-2"],
        quantities: [2, 1],
      }),
    ).toEqual({
      customerId: "cust-1",
      orderDate: "2026-01-31",
      items: [
        { productId: "prod-1", quantity: "2" },
        { productId: "prod-2", quantity: "1" },
      ],
    });
    expect(draftFromToolInput(null)).toBeNull();
    expect(draftFromToolInput({ customerId: 42 })).toBeNull();
    expect(draftFromToolInput({ productIds: "prod-1" })).toBeNull();
    expect(draftFromToolInput({ quantities: ["1"] })).toBeNull();
    expect(
      draftFromToolInput({
        productIds: Array.from({ length: 11 }, (_, index) => `prod-${index}`),
        quantities: [1],
      }),
    ).toBeNull();

    expect(classifyToolResult({ structuredContent: VALID_ORDER })).toEqual({
      status: "success",
      order: VALID_ORDER,
    });
    expect(
      classifyToolResult({
        isError: true,
        content: [{ type: "text", text: "create_order failed." }],
      }),
    ).toEqual({ status: "error", message: "create_order failed." });
    expect(classifyToolResult({ structuredContent: { orderId: "x", items: "bad" } })).toEqual({
      status: "error",
      message: "The create_order result did not include the expected order data.",
    });
    expect(classifyToolResult(42)).toEqual({
      status: "error",
      message: "The create_order result could not be read.",
    });
    expect(parseCreatedOrder(VALID_ORDER)).toEqual(VALID_ORDER);
  });
});

describe("OrderForm widget rendering", () => {
  it("renders loading, idle form, submitting, error and success states", () => {
    const loading = renderToStaticMarkup(
      createElement(OrderFormView, {
        state: { phase: "loading", draft: createEmptyOrderDraft() },
      }),
    );
    expect(loading).toContain("Loading order form");
    expect(loading).toContain('aria-busy="true"');

    const idle = renderToStaticMarkup(
      createElement(OrderFormView, {
        state: { phase: "idle", draft: VALID_DRAFT },
      }),
    );
    expect(idle).toContain("<form");
    expect(idle).toContain("Customer ID");
    expect(idle).toContain("Product ID 1");
    expect(idle).toContain("Quantity");
    expect(idle).toContain("Create order");
    expect(idle).toContain("Add item");
    expect(idle).toContain('value="cust-1"');
    expect(idle).toContain('value="2026-01-31"');

    const submitting = renderToStaticMarkup(
      createElement(OrderFormView, {
        state: { phase: "submitting", draft: VALID_DRAFT },
      }),
    );
    expect(submitting).toContain('aria-busy="true"');
    expect(submitting).toContain("Creating order…");
    expect(submitting).toContain("Submitting order…");
    expect(submitting).toContain("disabled");

    const error = renderToStaticMarkup(
      createElement(OrderFormView, {
        state: {
          phase: "error",
          draft: VALID_DRAFT,
          message: "403 Forbidden: company admins only.",
        },
      }),
    );
    expect(error).toContain('role="alert"');
    expect(error).toContain("403 Forbidden: company admins only.");
    expect(error).toContain("<form");

    const success = renderToStaticMarkup(
      createElement(OrderFormView, {
        state: {
          phase: "success",
          draft: VALID_DRAFT,
          message: "Order order-123 created for customer cust-1. Total: $30.00.",
          order: VALID_ORDER,
        },
      }),
    );
    expect(success).toContain("Order created");
    expect(success).toContain("order-123");
    expect(success).toContain("$30.00");
    expect(success).toContain("prod-1");
    expect(success).toContain("Create another order");
    expect(success).not.toContain("<form");
  });

  it("renders untrusted errors, order IDs and product IDs as escaped text, never as HTML", () => {
    const state: OrderFormState = {
      phase: "success",
      draft: VALID_DRAFT,
      message: "<img src=x onerror=alert(1)>",
      order: {
        orderId: "<script>alert(1)</script>",
        customerId: "<b onmouseover=alert(1)>cust</b>",
        total: "30.00",
        items: [
          {
            productId: "<svg onload=alert(1)>",
            quantity: 1,
            unitPrice: "10.00",
          },
        ],
      },
    };
    const rendered = renderToStaticMarkup(
      createElement(OrderFormView, { state }),
    );
    expect(rendered).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(rendered).not.toContain("<img src=x");
    expect(rendered).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(rendered).not.toContain("<script>alert(1)</script>");
    expect(rendered).toContain("&lt;b onmouseover=alert(1)&gt;cust&lt;/b&gt;");
    expect(rendered).not.toContain("<b onmouseover=alert(1)>");
    expect(rendered).toContain("&lt;svg onload=alert(1)&gt;");
    expect(rendered).not.toContain("<svg onload=alert(1)>");

    const errorRender = renderToStaticMarkup(
      createElement(OrderFormView, {
        state: {
          phase: "error",
          draft: VALID_DRAFT,
          message: '<img src=x onerror="alert(1)">',
        },
      }),
    );
    expect(errorRender).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(errorRender).not.toContain("<img src=x");
  });
});
