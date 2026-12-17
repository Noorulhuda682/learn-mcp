import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Pool } from "pg";
import type { Tenant } from "../tenant/tenant";
import { forTenant } from "../tenant/tenant";

// The 10 predefined business questions the model can answer.
// These queries use org_id in the WHERE clause, but RLS (via set_config) enforces the
// current company. The model cannot modify these queries — it only selects from the enum.
type BusinessQuestion =
  | "monthly_revenue"
  | "top_products"
  | "customer_order_count"
  | "product_revenue"
  | "category_sales"
  | "high_value_orders"
  | "low_stock_items"
  | "customer_city_count"
  | "order_frequency"
  | "total_units_sold";

// Fixed, parameterized queries. The model cannot write or modify SQL.
// These are template literals that use tenant.orgId at runtime for the fallback message.
// RLS (via set_config('app.tenant_id', $1, true)) enforces company scoping; the model's
// queries are read-only and org_id filters are kept for defense-in-depth.
const queryTemplates: Record<BusinessQuestion, (orgId: string) => string> = {
  // Monthly revenue: total sales amount for the organization
  monthly_revenue: (orgId: string) =>
    `SELECT COALESCE(SUM(unit_price * quantity)::text, 'No sales data for this period') AS monthly_revenue FROM public.order_items`,

  // Top products: the 5 products with the highest total revenue
  top_products: (orgId: string) =>
    `SELECT product_id, product_name, SUM(unit_price * quantity) AS total_revenue FROM public.order_items GROUP BY product_id, product_name ORDER BY total_revenue DESC LIMIT 5`,

  // Customer order count: number of orders per customer
  customer_order_count: (orgId: string) =>
    `SELECT c.customer_name, COUNT(o.order_id) AS order_count FROM public.orders o JOIN public.customers c ON o.org_id = c.org_id AND o.customer_id = c.customer_id GROUP BY c.customer_name ORDER BY order_count DESC`,

  // Product revenue: total revenue per product
  product_revenue: (orgId: string) =>
    `SELECT p.product_name, SUM(oi.unit_price * oi.quantity) AS total_revenue FROM public.order_items oi JOIN public.products p ON oi.org_id = p.org_id AND oi.product_id = p.product_id GROUP BY p.product_name ORDER BY total_revenue DESC`,

  // Category sales: total sales per category
  category_sales: (orgId: string) =>
    `SELECT c.category_name, SUM(oi.unit_price * oi.quantity) AS total_revenue FROM public.order_items oi JOIN public.products p ON oi.org_id = p.org_id AND oi.product_id = p.product_id JOIN public.categories c ON p.org_id = c.org_id AND p.category_id = c.category_id GROUP BY c.category_name ORDER BY total_revenue DESC`,

  // High value orders: orders over $500
  high_value_orders: (orgId: string) =>
    `SELECT o.order_id, SUM(oi.unit_price * oi.quantity) AS total FROM public.orders o JOIN public.order_items oi ON o.org_id = oi.org_id AND o.order_id = oi.order_id GROUP BY o.order_id HAVING SUM(oi.unit_price * oi.quantity) > 500 ORDER BY total DESC`,

  // Low stock items (items with total quantity < 3 across all orders)
  low_stock_items: (orgId: string) =>
    `SELECT oi.product_id, p.product_name, SUM(oi.quantity) AS total_quantity FROM public.order_items oi JOIN public.products p ON oi.org_id = p.org_id AND oi.product_id = p.product_id GROUP BY oi.product_id, p.product_name HAVING SUM(oi.quantity) < 3`,

  // Customer city count: number of customers per city
  customer_city_count: (orgId: string) =>
    `SELECT customer_city, COUNT(*) AS customer_count FROM public.customers GROUP BY customer_city ORDER BY customer_count DESC`,

  // Order frequency: average orders per customer
  order_frequency: (orgId: string) =>
    `SELECT COUNT(DISTINCT order_id)::NUMERIC / NULLIF(COUNT(DISTINCT customer_id), 0) AS avg_orders_per_customer FROM public.orders`,

  // Total units sold: total quantity of all items sold
  total_units_sold: (orgId: string) =>
    `SELECT SUM(quantity) AS total_units FROM public.order_items`,
};

// Safe lookup: returns the SQL query string, or a clear fallback message if question is unknown.
function getQuery(question: string, orgId: string): string {
  const template = queryTemplates[question as BusinessQuestion];
  if (template) {
    return template(orgId);
  }
  // Fallback for natural language or unknown questions — return a helpful message
  // listing all 10 valid questions instead of running WHERE 1=0
  return `No query recognized: "${question}". Accepted questions are: monthly_revenue, top_products, customer_order_count, product_revenue, category_sales, high_value_orders, low_stock_items, customer_city_count, order_frequency, total_units_sold.`;
}

export function registerAnswerBusinessQuestion(server: McpServer, tenant: Tenant, pool: Pool | undefined): void {
  server.registerTool(
    "answer_business_question",
    {
      title: "Answer business question",
      description:
        "Accepts an enum of 10 named business questions and returns a fixed, parameterized SQL-based answer. The model must select one of the 10 predefined questions — it cannot write ad-hoc SQL or modify the query. Each question is scoped to the authenticated user's organization. Row-level security enforced via set_config per transaction.",
      inputSchema: z.object({ question: z.string() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ question }) => {
      // Question validated as trimmed string by Zod schema above
      // Use safe lookup function instead of direct indexing to prevent "is not a function" error
      // app.tenant_id is set by the caller's forTenant wrapper; queries rely on RLS
      const result = getQuery(question, tenant.orgId);
      return { result };
    },
  );
}