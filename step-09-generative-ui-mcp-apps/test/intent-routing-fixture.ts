// Shared sample prompts for Stage 5 intent-routing and Stage 6 dual-client
// checks. These are offline fixtures: no model or network is called here.
//
// The same prompts appear in NOTES.md's manual Claude/ChatGPT checklist. Each
// sample names the tool and widget the assistant should choose, the arguments
// the tool schema should accept, and why the other two tools are not the right
// choice.

export const ROUTED_TOOLS = ["list_orders", "get_sales_summary", "create_order"] as const;
export type RoutedTool = (typeof ROUTED_TOOLS)[number];

export type ExpectedWidget = "OrdersTable" | "SalesChart" | "OrderForm";

export type IntentRoutingSample = {
  id: string;
  prompt: string;
  expectedTool: RoutedTool;
  expectedWidget: ExpectedWidget;
  expectedArgs?: Record<string, unknown>;
  contrast: string;
};

export const WIDGET_BY_TOOL: Record<RoutedTool, ExpectedWidget> = {
  list_orders: "OrdersTable",
  get_sales_summary: "SalesChart",
  create_order: "OrderForm",
};

export const INTENT_ROUTING_SAMPLES: readonly IntentRoutingSample[] = [
  {
    id: "table-recent-orders",
    prompt: "Show me my latest orders.",
    expectedTool: "list_orders",
    expectedWidget: "OrdersTable",
    expectedArgs: { limit: 20 },
    contrast: "Individual order rows, not aggregated totals or a new order.",
  },
  {
    id: "table-customer-filter",
    prompt: "List the orders for customer cust-001.",
    expectedTool: "list_orders",
    expectedWidget: "OrdersTable",
    expectedArgs: { customerId: "cust-001" },
    contrast: "Filtered individual orders, not sales by customer (get_sales_summary).",
  },
  {
    id: "table-date-range",
    prompt: "Which orders did we take in January 2026?",
    expectedTool: "list_orders",
    expectedWidget: "OrdersTable",
    expectedArgs: { dateFrom: "2026-01-01", dateTo: "2026-01-31" },
    contrast: "An order list filtered by date, not monthly revenue totals (get_sales_summary).",
  },
  {
    id: "table-next-page",
    prompt: "Show me the next page of orders.",
    expectedTool: "list_orders",
    expectedWidget: "OrdersTable",
    expectedArgs: { cursor: "djE6Mg==" },
    contrast: "Cursor pagination over orders, not a chart or a form.",
  },
  {
    id: "chart-monthly-revenue",
    prompt: "How much revenue did we make each month?",
    expectedTool: "get_sales_summary",
    expectedWidget: "SalesChart",
    expectedArgs: { group: "month" },
    contrast: "Aggregated revenue by month, not individual order rows.",
  },
  {
    id: "chart-monthly-sales",
    prompt: "Show me a chart of sales by month.",
    expectedTool: "get_sales_summary",
    expectedWidget: "SalesChart",
    expectedArgs: { group: "month" },
    contrast: "A monthly sales chart, not the orders table.",
  },
  {
    id: "chart-top-products",
    prompt: "Which products brought in the most sales?",
    expectedTool: "get_sales_summary",
    expectedWidget: "SalesChart",
    expectedArgs: { group: "product" },
    contrast: "Product sales ranking, not a list of individual product orders.",
  },
  {
    id: "chart-customer-breakdown",
    prompt: "Break down our sales by customer.",
    expectedTool: "get_sales_summary",
    expectedWidget: "SalesChart",
    expectedArgs: { group: "customer" },
    contrast: "Aggregated sales per customer, not one customer's order list (list_orders).",
  },
  {
    id: "form-place-order",
    prompt: "Create an order for customer cust-001 with 2 units of prod-001.",
    expectedTool: "create_order",
    expectedWidget: "OrderForm",
    expectedArgs: {
      customerId: "cust-001",
      productIds: ["prod-001"],
      quantities: [2],
    },
    contrast: "A write that places a new order, not viewing or summarizing orders.",
  },
  {
    id: "form-multi-item-order",
    prompt: "Place a new order for customer cust-001 with 3 of prod-001 and 1 of prod-002.",
    expectedTool: "create_order",
    expectedWidget: "OrderForm",
    expectedArgs: {
      customerId: "cust-001",
      productIds: ["prod-001", "prod-002"],
      quantities: [3, 1],
    },
    contrast: "Multi-item order entry, not an orders table.",
  },
  {
    id: "form-open-form",
    prompt: "I want to fill in the order form for a new order.",
    expectedTool: "create_order",
    expectedWidget: "OrderForm",
    contrast: "Order-entry intent, not a report or an existing-order view.",
  },
  {
    id: "form-new-order",
    prompt: "I need to place a new order.",
    expectedTool: "create_order",
    expectedWidget: "OrderForm",
    contrast:
      "New-order intent; the assistant should collect or open the order form, not list or chart existing sales.",
  },
];
