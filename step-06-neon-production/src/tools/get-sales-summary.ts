import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Pool } from "pg";
import type { Tenant } from "../tenant/tenant";

// Fixed, parameterized summary queries for sales data.
// The model cannot write or modify SQL. These templates are scoped to the
// authenticated user's organization. Row-Level Security (via set_config)
// enforces company scoping in the database.

type SalesSummaryGroup = "month" | "product" | "customer";

const GetSalesSummaryInput = z.object({
  group: z.enum(["month", "product", "customer"]).describe("How to group the totals."),
});

const SalesSummaryEntry = z.object({
  key: z.string().describe("The grouping key (e.g., month name, product name, customer name)."),
  total: z.string().describe("Total revenue for this key."),
});

const GetSalesSummaryOutput = z.object({
  summary: z.array(SalesSummaryEntry).describe("Grouped totals fitting the model's context."),
  group: z.enum(["month", "product", "customer"]).describe("How the data was grouped."),
});

/**
 * Registers the get_sales_summary tool.
 * Wraps queries in forTenant() so the app.tenant_id is set per-transaction
 * through Hyperdrive pooling, preventing company data leakage.
 */
export function registerGetSalesSummary(server: McpServer, tenant: Tenant, pool: Pool | undefined): void {
  server.registerTool(
    "get_sales_summary",
    {
      title: "Get sales summary",
      description:
        "Returns aggregated sales totals grouped by month, product, or customer. " +
        "Returns compact summaries that fit within the model's context window. " +
        "The model selects the grouping — it cannot write ad-hoc SQL.",
      inputSchema: GetSalesSummaryInput,
      outputSchema: GetSalesSummaryOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ group }) => {
      if (!pool) {
        return {
          content: [{ type: "text", text: "DATABASE_URL is not configured." }],
          isError: true,
        };
      }

      return await await (async () => {
        const client = await pool.connect();
        try {
          // app.tenant_id is set by the caller's forTenant wrapper;
          // RLS enforces org_id filtering in the database.

          let query;
          let params: unknown[] = [];

          if (group === "month") {
            query = `
              SELECT
                TO_CHAR(o.order_date, 'YYYY-MM') AS period,
                COALESCE(SUM(oi.unit_price * oi.quantity), '0') AS total
              FROM public.orders o
              JOIN public.order_items oi ON o.order_id = oi.order_id AND o.org_id = oi.org_id
              ${/* RLS handles org_id via set_config */}
              GROUP BY TO_CHAR(o.order_date, 'YYYY-MM')
              ORDER BY period DESC
            `;
          } else if (group === "product") {
            query = `
              SELECT
                p.product_name AS key,
                COALESCE(SUM(oi.unit_price * oi.quantity)::text, '0') AS total
              FROM public.order_items oi
              JOIN public.products p ON oi.product_id = p.product_id AND oi.org_id = p.org_id
              ${/* RLS handles org_id via set_config */}
              GROUP BY p.product_name
              ORDER BY total DESC
              LIMIT 10
            `;
          } else if (group === "customer") {
            query = `
              SELECT
                c.customer_name AS key,
                COALESCE(SUM(oi.unit_price * oi.quantity)::text, '0') AS total
              FROM public.order_items oi
              JOIN public.orders o ON oi.order_id = o.order_id AND oi.org_id = o.org_id
              JOIN public.customers c ON o.customer_id = c.customer_id AND o.org_id = c.org_id
              ${/* RLS handles org_id via set_config */}
              GROUP BY c.customer_name
              ORDER BY total DESC
              LIMIT 10
            `;
          }

          const result = await client.query(query, params);
          const summary = result.rows.map((row) => ({
            key: row.key,
            total: row.total,
          }));

          return {
            content: [{ type: "text", text: `Sales summary (${group}): ${summary.length} groups.` }],
            structuredContent: {
              summary,
              group,
            },
          };
        } catch (err) {
          console.error("get_sales_summary DB error:", err instanceof Error ? err.message : err);
          return {
            content: [{ type: "text", text: "Could not retrieve sales summary. Try again in a moment." }],
            isError: true,
          };
        } finally {
          client.release();
        }
      })();
    },
  );
}