import { describe, expect, it } from "vitest";
import {
  DENY_ALL_CSP,
  ORDER_FORM_URI,
  ORDERS_TABLE_URI,
  SALES_CHART_URI,
  WIDGETS,
} from "../src/ui/resources";
import { listResources, listTools } from "./helpers";
import {
  INTENT_ROUTING_SAMPLES,
  ROUTED_TOOLS,
  WIDGET_BY_TOOL,
  type RoutedTool,
} from "./intent-routing-fixture";

type SchemaProperty = {
  type?: string;
  enum?: unknown[];
  items?: { type?: string };
};

type ToolEntry = {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: {
    type?: string;
    properties?: Record<string, SchemaProperty>;
    required?: string[];
  };
  annotations?: Record<string, boolean>;
  _meta?: { ui?: { resourceUri?: string } };
};

type ResourceEntry = {
  uri: string;
  name?: string;
  description?: string;
  mimeType?: string;
  _meta?: { ui?: { csp?: unknown } };
};

const EXPECTED_URI: Record<RoutedTool, string> = {
  list_orders: ORDERS_TABLE_URI,
  get_sales_summary: SALES_CHART_URI,
  create_order: ORDER_FORM_URI,
};

const EXPECTED_WIDGET_KEY: Record<RoutedTool, keyof typeof WIDGETS> = {
  list_orders: "ordersTable",
  get_sales_summary: "salesChart",
  create_order: "orderForm",
};

const TENANT_INPUT_KEYS = [
  "orgId",
  "org_id",
  "companyId",
  "company_id",
  "tenantId",
  "tenant_id",
  "userId",
  "user_id",
];

async function fetchDiscovery(): Promise<{
  tools: ToolEntry[];
  resources: ResourceEntry[];
}> {
  const toolsBody = (await (await listTools(1)).json()) as {
    result: { tools: ToolEntry[] };
  };
  const resourcesBody = (await (await listResources(2)).json()) as {
    result: { resources: ResourceEntry[] };
  };
  return {
    tools: toolsBody.result.tools,
    resources: resourcesBody.result.resources,
  };
}

describe("intent routing across the three Stockroom tools", () => {
  it("links each tool to a distinct widget with sharpened routing descriptions and preserved annotations", async () => {
    const { tools, resources } = await fetchDiscovery();
    const toolByName = new Map(tools.map((tool) => [tool.name, tool]));
    const resourceByUri = new Map(resources.map((resource) => [resource.uri, resource]));

    // Each tool explains what it is for and names the other two so the model
    // can choose between table, chart and form explicitly.
    const requiredPhrases: Record<RoutedTool, string[]> = {
      list_orders: [
        "individual orders",
        "order history",
        "cursor pagination",
        "date range",
        "customer",
        "product",
        "OrdersTable",
        "signed-in user's company",
        "Read-only",
      ],
      get_sales_summary: [
        "aggregated revenue",
        "by month, product",
        "or customer",
        "SalesChart",
        "signed-in user's company",
        "Read-only",
      ],
      create_order: [
        "OrderForm",
        "new order",
        "order-entry form",
        "Write operation",
        "company admin",
        "re-checked live",
        "403 error",
        "same company",
        "atomically",
      ],
    };

    for (const toolName of ROUTED_TOOLS) {
      const tool = toolByName.get(toolName);
      expect(tool, `${toolName} should be registered`).toBeDefined();
      expect(tool?._meta?.ui?.resourceUri).toBe(EXPECTED_URI[toolName]);

      const description = tool?.description ?? "";
      for (const phrase of requiredPhrases[toolName]) {
        expect(description, `${toolName} description should mention "${phrase}"`).toContain(
          phrase,
        );
      }
      for (const otherTool of ROUTED_TOOLS) {
        if (otherTool !== toolName) {
          expect(description, `${toolName} description should contrast with ${otherTool}`).toContain(
            otherTool,
          );
        }
      }

      // No tool input may accept a company or user identifier: tenant scope
      // always comes from the verified token.
      const properties = Object.keys(tool?.inputSchema?.properties ?? {});
      expect(properties.length, `${toolName} should have input properties`).toBeGreaterThan(0);
      for (const tenantKey of TENANT_INPUT_KEYS) {
        expect(properties, `${toolName} must not accept ${tenantKey}`).not.toContain(tenantKey);
      }

      // The linked resource is listed with matching descriptive metadata and
      // strict deny-all CSP.
      const widget = WIDGETS[EXPECTED_WIDGET_KEY[toolName]];
      const resource = resourceByUri.get(EXPECTED_URI[toolName]);
      expect(resource, `${EXPECTED_URI[toolName]} should be listed`).toBeDefined();
      expect(resource?.name).toBe(widget.name);
      expect(resource?.description).toBe(widget.description);
      expect(resource?.mimeType).toBe("text/html;profile=mcp-app");
      expect(resource?._meta?.ui?.csp).toEqual(DENY_ALL_CSP);
    }

    // App metadata descriptions describe the linked tool and its role.
    expect(WIDGETS.ordersTable.description).toContain("OrdersTable");
    expect(WIDGETS.ordersTable.description).toContain("list_orders");
    expect(WIDGETS.ordersTable.description).toContain("individual orders");
    expect(WIDGETS.ordersTable.description).toContain("filtered");
    expect(WIDGETS.ordersTable.description).toContain("paginated");

    expect(WIDGETS.salesChart.description).toContain("SalesChart");
    expect(WIDGETS.salesChart.description).toContain("get_sales_summary");
    expect(WIDGETS.salesChart.description).toContain("aggregated sales totals");
    expect(WIDGETS.salesChart.description).toContain("month, product or customer");

    expect(WIDGETS.orderForm.description).toContain("OrderForm");
    expect(WIDGETS.orderForm.description).toContain("create_order");
    expect(WIDGETS.orderForm.description).toContain("submitting");
    expect(WIDGETS.orderForm.description).toContain("success");
    expect(WIDGETS.orderForm.description).toContain("error");

    // UI annotations stay intact while descriptions change.
    for (const readOnlyTool of ["list_orders", "get_sales_summary"] as const) {
      const annotations = toolByName.get(readOnlyTool)?.annotations;
      expect(annotations?.readOnlyHint).toBe(true);
      expect(annotations?.openWorldHint).toBe(false);
      expect(annotations?.destructiveHint).toBeUndefined();
    }
    const writeAnnotations = toolByName.get("create_order")?.annotations;
    expect(writeAnnotations?.readOnlyHint).toBe(false);
    expect(writeAnnotations?.destructiveHint).toBe(true);
    expect(writeAnnotations?.idempotentHint).toBe(false);
    expect(writeAnnotations?.openWorldHint).toBe(false);
  });

  it("keeps the sample prompt fixture complete, unique and compatible with tool schemas", async () => {
    const { tools } = await fetchDiscovery();
    const toolByName = new Map(tools.map((tool) => [tool.name, tool]));

    expect(INTENT_ROUTING_SAMPLES.length).toBe(12);
    expect(new Set(INTENT_ROUTING_SAMPLES.map((sample) => sample.id)).size).toBe(
      INTENT_ROUTING_SAMPLES.length,
    );
    expect(new Set(INTENT_ROUTING_SAMPLES.map((sample) => sample.prompt)).size).toBe(
      INTENT_ROUTING_SAMPLES.length,
    );

    const counts = new Map<RoutedTool, number>();
    for (const sample of INTENT_ROUTING_SAMPLES) {
      counts.set(sample.expectedTool, (counts.get(sample.expectedTool) ?? 0) + 1);
      expect(sample.expectedWidget).toBe(WIDGET_BY_TOOL[sample.expectedTool]);
      expect(sample.prompt.trim().length).toBeGreaterThan(8);
      expect(sample.contrast.trim().length).toBeGreaterThan(10);

      // The tool advertised for this prompt links to the expected widget.
      const tool = toolByName.get(sample.expectedTool);
      expect(tool).toBeDefined();
      const widget = WIDGETS[EXPECTED_WIDGET_KEY[sample.expectedTool]];
      expect(tool?._meta?.ui?.resourceUri).toBe(widget.uri);

      // Every expected argument must be a declared input property, and enum
      // values must be one of the schema's allowed values. Tenant identifiers
      // can never appear.
      const properties = tool?.inputSchema?.properties ?? {};
      for (const [key, value] of Object.entries(sample.expectedArgs ?? {})) {
        expect(properties, `${sample.id}: unexpected input property ${key}`).toHaveProperty(key);
        expect(TENANT_INPUT_KEYS).not.toContain(key);
        const property = properties[key];
        if (property?.enum) {
          expect(property.enum).toContain(value);
        }
        if (key === "productIds" || key === "quantities") {
          expect(Array.isArray(value)).toBe(true);
        }
      }
      if (sample.expectedArgs?.productIds && sample.expectedArgs?.quantities) {
        expect((sample.expectedArgs.productIds as unknown[]).length).toBe(
          (sample.expectedArgs.quantities as unknown[]).length,
        );
      }
    }

    // Four prompts for the table, four for the chart and four for the form.
    for (const toolName of ROUTED_TOOLS) {
      expect(counts.get(toolName)).toBe(4);
    }
  });
});
