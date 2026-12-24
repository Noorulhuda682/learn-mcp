import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { SALES_CHART_URI } from "../ui/resources";
import type { Tenant } from "../tenant/tenant";
import type { TenantDatabase } from "../tenant/router";
import { databaseFailure } from "./errors";

// Fixed, parameterized summary queries for sales data.
// These templates are scoped to the authenticated user's company.
// Explicit org_id filtering via current_setting plus forced RLS keeps every
// group within one company, and the model cannot write ad-hoc SQL.

const GetSalesSummaryInput = z.object({
  group: z
    .enum(["month", "product", "customer"])
    .describe("How to group the sales totals: by month, product or customer."),
});

const GetSalesSummaryOutput = z.object({
  summary: z
    .array(
      z.object({
        key: z
          .string()
          .describe("The grouping key (for example 2026-01, a product name or a customer name)."),
        total: z.string().describe("The total sales amount for this key, as a decimal string."),
      }),
    )
    .describe("Aggregated sales buckets for the signed-in company. Empty when there are no sales."),
  group: z.enum(["month", "product", "customer"]).describe("The grouping used for this summary."),
});

// Empty-state message when no sales data exists for the tenant.
const NO_SALES_MESSAGE = "No sales data for this period. Create an order first to see sales here.";

// Renders the SalesChart widget in hosts that support MCP Apps. Every query
// runs inside the verified tenant's transaction, so the company comes only
// from the token and never from tool input.
export function registerGetSalesSummary(
  server: McpServer,
  tenant: Tenant,
  db: TenantDatabase,
): void {
  registerAppTool(
    server,
    "get_sales_summary",
    {
      title: "Get sales summary",
      description:
        "Summarize this company's sales as aggregated revenue totals grouped by month, product " +
        "or customer. Choose get_sales_summary when the user asks how much was sold, wants sales " +
        "totals or trends over time, or wants a breakdown or ranking by product or customer (for " +
        "example \"sales by month\", \"monthly revenue\" or \"top products\"); it renders the " +
        "SalesChart widget. Do not use it when the user wants individual orders or order history " +
        "(use list_orders) or wants to enter or place a new order (use create_order). Read-only; " +
        "results come only from the signed-in user's company, and it returns a concise text " +
        "summary plus structured buckets for text-only clients.",
      inputSchema: GetSalesSummaryInput,
      outputSchema: GetSalesSummaryOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: SALES_CHART_URI } },
    },
    async ({ group }) => {
      try {
        return await db.withTenant(tenant, async (client) => {
          // app.tenant_id is set by withTenant() via set_config() inside the
          // transaction, which ends at commit. Pooled connections never carry
          // one company's setting to the next request.
          let query = "";

          if (group === "month") {
            query = `
              SELECT
                TO_CHAR(o.order_date, 'YYYY-MM') AS key,
                COALESCE(SUM(oi.unit_price * oi.quantity)::text, '0') AS total
              FROM public.orders o
              JOIN public.order_items oi
                ON oi.order_id = o.order_id AND oi.org_id = o.org_id
              WHERE o.org_id = current_setting('app.tenant_id', true)
              GROUP BY TO_CHAR(o.order_date, 'YYYY-MM')
              ORDER BY key DESC
            `;
          } else if (group === "product") {
            query = `
              SELECT
                p.product_name AS key,
                COALESCE(SUM(oi.unit_price * oi.quantity)::text, '0') AS total
              FROM public.order_items oi
              JOIN public.products p
                ON oi.product_id = p.product_id AND oi.org_id = p.org_id
              WHERE oi.org_id = current_setting('app.tenant_id', true)
              GROUP BY p.product_name
              ORDER BY SUM(oi.unit_price * oi.quantity) DESC NULLS LAST, key ASC
              LIMIT 10
            `;
          } else {
            query = `
              SELECT
                c.customer_name AS key,
                COALESCE(SUM(oi.unit_price * oi.quantity)::text, '0') AS total
              FROM public.order_items oi
              JOIN public.orders o
                ON oi.order_id = o.order_id AND oi.org_id = o.org_id
              JOIN public.customers c
                ON o.customer_id = c.customer_id AND o.org_id = c.org_id
              WHERE oi.org_id = current_setting('app.tenant_id', true)
              GROUP BY c.customer_name
              ORDER BY SUM(oi.unit_price * oi.quantity) DESC NULLS LAST, key ASC
              LIMIT 10
            `;
          }

          const result = await client.query<{ key: string; total: string }>(query);
          const summary = result.rows.map((row) => ({
            key: String(row.key),
            total: String(row.total),
          }));

          // Empty-state UX: return an explicit message rather than a count
          // that could imply data exists for this company.
          if (summary.length === 0) {
            return {
              content: [{ type: "text" as const, text: NO_SALES_MESSAGE }],
              structuredContent: {
                summary: [],
                group,
              },
            };
          }

          return {
            content: [
              { type: "text" as const, text: `Sales summary (${group}): ${summary.length} groups.` },
            ],
            structuredContent: {
              summary,
              group,
            },
          };
        });
      } catch (err) {
        return databaseFailure("get_sales_summary", err, "Try again in a moment.", tenant.orgId);
      }
    },
  );
}
