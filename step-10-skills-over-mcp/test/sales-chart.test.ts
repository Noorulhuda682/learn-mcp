import { env } from "cloudflare:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createTenantRouter } from "../src/tenant/router";
import { DENY_ALL_CSP, SALES_CHART_URI, WIDGETS } from "../src/ui/resources";
import {
  classifyToolResult,
  formatTotal,
  parseSalesChartData,
  type SalesChartData,
} from "../widgets/sales-chart/data";
import { SalesChartView } from "../widgets/sales-chart/SalesChartView";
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

function createdOrder(reply: ToolReply): { orderId: string; total: string } {
  expect(reply.result.isError).toBeUndefined();
  return reply.result.structuredContent as unknown as { orderId: string; total: string };
}

async function seedCompany(
  user: TestUser,
  prefix: string,
  unitPrice: string,
): Promise<void> {
  await seedSalesData(db, tenantOf(user), {
    categoryId: `${prefix}-cat`,
    categoryName: `${prefix} Category`,
    customerId: `${prefix}-customer`,
    customerName: `${prefix}'s Customer`,
    customerEmail: `${prefix.toLowerCase()}@example.com`,
    customerCity: `${prefix} City`,
    productId: `${prefix}-product`,
    productName: `${prefix} Product`,
    unitPrice,
  });
}

describe("get_sales_summary and the SalesChart widget", () => {
  it("links get_sales_summary to the ui:// SalesChart resource with read-only metadata", async () => {
    const toolsBody = (await (await listTools(1)).json()) as {
      result: {
        tools: {
          name: string;
          annotations?: Record<string, boolean>;
          _meta?: { ui?: { resourceUri?: string } };
        }[];
      };
    };
    const tool = toolsBody.result.tools.find((entry) => entry.name === "get_sales_summary");
    expect(tool).toBeDefined();
    expect(tool?._meta?.ui?.resourceUri).toBe(SALES_CHART_URI);
    expect(tool?.annotations?.readOnlyHint).toBe(true);
    expect(tool?.annotations?.destructiveHint).toBeUndefined();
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
      (entry) => entry.uri === SALES_CHART_URI,
    );
    expect(resource).toBeDefined();
    expect(resource?.name).toBe(WIDGETS.salesChart.name);
    expect(resource?.mimeType).toBe(MCP_APP_MIME);
    expect(resource?._meta?.ui?.csp).toEqual(DENY_ALL_CSP);

    const user = await signInNewUser();
    const response = await readResourceAs(user, 3, SALES_CHART_URI);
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
    expect(content?.uri).toBe(SALES_CHART_URI);
    expect(content?.mimeType).toBe(MCP_APP_MIME);
    expect(content?.text).toBe(WIDGETS.salesChart.html);
    expect(content?._meta?.ui?.csp).toEqual(DENY_ALL_CSP);
  });

  it("returns only the caller's company summaries for month, product and customer", async () => {
    const ada = await signInNewUser();
    const grace = await signInNewUser();
    const empty = await signInNewUser();
    await seedCompany(ada, "Ada", "100.00");
    await seedCompany(grace, "Grace", "40.00");

    const adaOrder = createdOrder(
      await readReply(
        await callToolAs(ada, 1, "create_order", {
          customerId: "Ada-customer",
          productIds: ["Ada-product"],
          quantities: [2],
          orderDate: "2026-01-15",
        }),
      ),
    );
    const graceOrder = createdOrder(
      await readReply(
        await callToolAs(grace, 2, "create_order", {
          customerId: "Grace-customer",
          productIds: ["Grace-product"],
          quantities: [3],
          orderDate: "2026-02-20",
        }),
      ),
    );
    expect(adaOrder.total).toBe("200.00");
    expect(graceOrder.total).toBe("120.00");

    const adaCustomer = await readReply(
      await callToolAs(ada, 3, "get_sales_summary", { group: "customer" }),
    );
    expect(adaCustomer.result.isError).toBeUndefined();
    expect(adaCustomer.result.structuredContent).toEqual({
      summary: [{ key: "Ada's Customer", total: "200.00" }],
      group: "customer",
    });
    expect(adaCustomer.result.content[0].text).toBe(
      "Sales summary (customer): 1 groups.",
    );
    expect(JSON.stringify(adaCustomer.result)).not.toContain("Grace");

    const adaProduct = await readReply(
      await callToolAs(ada, 4, "get_sales_summary", { group: "product" }),
    );
    expect(adaProduct.result.structuredContent).toEqual({
      summary: [{ key: "Ada Product", total: "200.00" }],
      group: "product",
    });
    expect(JSON.stringify(adaProduct.result)).not.toContain("Grace");

    const adaMonth = await readReply(
      await callToolAs(ada, 5, "get_sales_summary", { group: "month" }),
    );
    expect(adaMonth.result.structuredContent).toEqual({
      summary: [{ key: "2026-01", total: "200.00" }],
      group: "month",
    });
    expect(JSON.stringify(adaMonth.result)).not.toContain("2026-02");

    const graceCustomer = await readReply(
      await callToolAs(grace, 6, "get_sales_summary", { group: "customer" }),
    );
    expect(graceCustomer.result.isError).toBeUndefined();
    expect(graceCustomer.result.structuredContent).toEqual({
      summary: [{ key: "Grace's Customer", total: "120.00" }],
      group: "customer",
    });
    expect(JSON.stringify(graceCustomer.result)).not.toContain("Ada");

    const graceProduct = await readReply(
      await callToolAs(grace, 7, "get_sales_summary", { group: "product" }),
    );
    expect(graceProduct.result.structuredContent).toEqual({
      summary: [{ key: "Grace Product", total: "120.00" }],
      group: "product",
    });
    expect(JSON.stringify(graceProduct.result)).not.toContain("Ada");

    const graceMonth = await readReply(
      await callToolAs(grace, 8, "get_sales_summary", { group: "month" }),
    );
    expect(graceMonth.result.structuredContent).toEqual({
      summary: [{ key: "2026-02", total: "120.00" }],
      group: "month",
    });
    expect(JSON.stringify(graceMonth.result)).not.toContain("2026-01");

    const emptyReply = await readReply(
      await callToolAs(empty, 9, "get_sales_summary", { group: "customer" }),
    );
    expect(emptyReply.result.isError).toBeUndefined();
    expect(emptyReply.result.structuredContent).toEqual({ summary: [], group: "customer" });
    expect(emptyReply.result.content[0].text).toBe(
      "No sales data for this period. Create an order first to see sales here.",
    );
    expect(JSON.stringify(emptyReply.result)).not.toContain("Ada");
    expect(JSON.stringify(emptyReply.result)).not.toContain("Grace");
  });

  it("parses summaries defensively and turns tool errors into error states", () => {
    const data: SalesChartData = {
      summary: [{ key: "2026-01", total: "200.00" }],
      group: "month",
    };
    expect(parseSalesChartData(data)).toEqual(data);
    expect(classifyToolResult({ structuredContent: data })).toEqual({
      status: "ready",
      data,
    });

    expect(
      classifyToolResult({
        isError: true,
        content: [{ type: "text", text: "get_sales_summary failed." }],
      }),
    ).toEqual({ status: "error", message: "get_sales_summary failed." });

    expect(classifyToolResult("not an object")).toEqual({
      status: "error",
      message: "The sales summary result could not be read.",
    });
    expect(classifyToolResult({ structuredContent: { summary: "bad", group: "month" } })).toEqual({
      status: "error",
      message: "The sales summary result did not include the expected summary data.",
    });
    expect(classifyToolResult({ structuredContent: { summary: [], group: "week" } })).toEqual({
      status: "error",
      message: "The sales summary result did not include the expected summary data.",
    });
    expect(
      parseSalesChartData({
        summary: [{ key: "Ada", total: 123 }],
        group: "customer",
      }),
    ).toBeNull();
    expect(formatTotal("200.00")).toBe("$200.00");
    expect(formatTotal("not-a-number")).toBe("not-a-number");
  });
});

describe("SalesChart widget rendering", () => {
  const populatedData: SalesChartData = {
    summary: [
      { key: "Ada's Customer", total: "200.00" },
      { key: "2026-01", total: "0.00" },
    ],
    group: "customer",
  };

  it("renders loading, empty, error and populated states", () => {
    const loading = renderToStaticMarkup(
      createElement(SalesChartView, { state: { status: "loading" } }),
    );
    expect(loading).toContain("Loading sales summary");
    expect(loading).toContain('aria-busy="true"');

    const empty = renderToStaticMarkup(
      createElement(SalesChartView, {
        state: { status: "ready", data: { summary: [], group: "product" } },
      }),
    );
    expect(empty).toContain("No sales to chart yet.");

    const failure = renderToStaticMarkup(
      createElement(SalesChartView, {
        state: { status: "error", message: "The database is unavailable." },
      }),
    );
    expect(failure).toContain('role="alert"');
    expect(failure).toContain("The database is unavailable.");

    const populated = renderToStaticMarkup(
      createElement(SalesChartView, {
        state: { status: "ready", data: populatedData },
      }),
    );
    expect(populated).toContain("<svg");
    expect(populated).toContain('role="img"');
    expect(populated).toContain('aria-labelledby="sales-chart-title sales-chart-desc"');
    expect(populated).toContain('class="sales-bar"');
    expect(populated).toContain("$200.00");
    // React escapes the apostrophe in static HTML, which stays plain text.
    expect(populated).toContain("Ada&#x27;s Customer");
    expect(populated).toContain("2026-01");
    expect(populated).toContain("By customer");
    expect(populated).not.toContain("NaN");
  });

  it("renders untrusted keys, totals and errors as escaped text, never as HTML", () => {
    const hostile: SalesChartData = {
      summary: [
        { key: "<img src=x onerror=alert(1)>", total: "5.00" },
        { key: "<script>alert(1)</script>", total: "<svg onload=alert(1)>" },
      ],
      group: "product",
    };
    const rendered = renderToStaticMarkup(
      createElement(SalesChartView, {
        state: { status: "ready", data: hostile },
      }),
    );
    expect(rendered).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(rendered).not.toContain("<img src=x");
    expect(rendered).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(rendered).not.toContain("<script>alert(1)</script>");
    expect(rendered).toContain("&lt;svg onload=alert(1)&gt;");
    expect(rendered).not.toContain("<svg onload=alert(1)>");

    const errorRender = renderToStaticMarkup(
      createElement(SalesChartView, {
        state: { status: "error", message: "<img src=x onerror=alert(1)>" },
      }),
    );
    expect(errorRender).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(errorRender).not.toContain("<img src=x");
  });
});
