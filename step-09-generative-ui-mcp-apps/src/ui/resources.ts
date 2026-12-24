import type { McpUiResourceMeta } from "@modelcontextprotocol/ext-apps";
import {
  registerAppResource,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
// Built by `npm run build:widgets` into dist/widgets/. Wrangler's default module
// rule imports *.html as text, so the Worker bundles the finished HTML inline.
import ordersTableHtml from "../../dist/widgets/orders-table.html";
import orderFormHtml from "../../dist/widgets/order-form.html";
import salesChartHtml from "../../dist/widgets/sales-chart.html";
import smokeTestHtml from "../../dist/widgets/smoke-test.html";

// Stable ui:// addresses that tools reference in _meta.ui.resourceUri.
export const ORDERS_TABLE_URI = "ui://widgets/orders-table.html" as const;
export const SALES_CHART_URI = "ui://widgets/sales-chart.html" as const;
export const ORDER_FORM_URI = "ui://widgets/order-form.html" as const;

// Strict deny-by-default CSP for every widget: the Vite bundles inline their JS
// and CSS, so no external origins are needed for connections, resources, frames
// or base URIs. An empty list allows none.
export const DENY_ALL_CSP: NonNullable<McpUiResourceMeta["csp"]> = {
  connectDomains: [],
  resourceDomains: [],
  frameDomains: [],
  baseUriDomains: [],
};

export type Widget = {
  /** Human-readable resource name shown in resources/list. */
  name: string;
  description: string;
  /** Stable ui:// address that tools reference in _meta.ui.resourceUri. */
  uri: `ui://widgets/${string}`;
  /** Self-contained HTML produced by the widget build. */
  html: string;
};

// Every widget built by `npm run build:widgets` (dist/widgets/<name>.html).
export const WIDGETS = {
  smokeTest: {
    name: "Stockroom smoke test",
    description: "Minimal widget proving the MCP Apps build and resource pipeline.",
    uri: "ui://widgets/smoke-test.html",
    html: smokeTestHtml,
  },
  ordersTable: {
    name: "Stockroom orders table",
    description:
      "Read-only OrdersTable widget for list_orders: individual orders with dates, customers, products and totals, supporting filtered and paginated results from the signed-in company.",
    uri: ORDERS_TABLE_URI,
    html: ordersTableHtml,
  },
  salesChart: {
    name: "Stockroom sales chart",
    description:
      "Read-only SalesChart widget for get_sales_summary: accessible bar chart and breakdown table of the signed-in company's aggregated sales totals by month, product or customer.",
    uri: SALES_CHART_URI,
    html: salesChartHtml,
  },
  orderForm: {
    name: "Stockroom order form",
    description:
      "Interactive OrderForm widget for create_order: submits customer, product, quantity and optional date entries back through the MCP host and shows submitting, success and error states.",
    uri: ORDER_FORM_URI,
    html: orderFormHtml,
  },
} satisfies Record<string, Widget>;

// Registers one bundled widget as a ui:// MCP App resource. registerAppResource
// sets the standard MCP Apps MIME type ("text/html;profile=mcp-app"), and the
// CSP metadata appears both in resources/list and on each resources/read item.
export function registerWidgetResource(server: McpServer, widget: Widget): void {
  const ui: McpUiResourceMeta = { csp: DENY_ALL_CSP };
  registerAppResource(
    server,
    widget.name,
    widget.uri,
    {
      description: widget.description,
      _meta: { ui },
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: RESOURCE_MIME_TYPE,
          text: widget.html,
          _meta: { ui },
        },
      ],
    }),
  );
}

// Registers every ui:// widget. Widgets contain no company data, so the same
// resource is served to every authenticated caller.
export function registerUiResources(server: McpServer): void {
  for (const widget of Object.values(WIDGETS)) {
    registerWidgetResource(server, widget);
  }
}
