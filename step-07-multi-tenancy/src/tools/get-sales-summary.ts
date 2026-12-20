import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Tenant } from "../tenant/tenant";
import type { TenantDatabase } from "../tenant/router";
import { databaseFailure } from "./errors";

// Fixed, parameterized summary queries for sales data.
// These templates are scoped to the authenticated user's organization.
// Explicit org_id filtering via current_setting ensures company scoping
// in the database, preventing data leakage across companies.

type SalesSummaryGroup = "month" | "product" | "customer";

const GetSalesSummaryInput = z.object({
  group: z.enum(["month", "product", "customer"]).describe("The grouping for the summary."),
});

const GetSalesSummaryOutput = z.object({
  summary: z.array(
    z.object({
      key: z.string().describe("The grouping key (e.g., month name, product name, customer name)."),
      total: z.string().describe("The total sales amount for this key."),
    })
  ),
  group: z.enum(["month", "product", "customer"]).describe("The grouping for the summary."),
});

// Empty-state message when no sales data exists for the tenant
const NO_SALES_MESSAGE = "No sales data for this period. Create an order first to see sales here.";

export function registerGetSalesSummary(server: McpServer, tenant: Tenant, db: TenantDatabase): void {
  server.registerTool(
    "get_sales_summary",
    {
      title: "Get sales summary",
      description:
        "Returns aggregated sales totals grouped by month, product, or customer. " +
        "Returns compact summaries that fit within the model's context window. " +
        "The model selects the grouping — it cannot write ad-hoc SQL.",
      inputSchema: GetSalesSummaryInput.shape,
      outputSchema: GetSalesSummaryOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ group }) => {
      try {
        return await db.withTenant(tenant, async (client) => {
        // app.tenant_id is set by withTenant() via set_config() inside the transaction,
        // which ends at commit. Pooled connections never carry company over.

        let query = "";

        if (group === "month") {
          query = `
            SELECT
              TO_CHAR(o.order_date, 'YYYY-MM') AS period,
              COALESCE(SUM(oi.unit_price * oi.quantity), '0') AS total
            FROM public.orders o
            JOIN public.order_items oi ON o.order_id = oi.order_id AND o.org_id = oi.org_id
            WHERE o.org_id = current_setting('app.tenant_id', true)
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
            WHERE oi.org_id = current_setting('app.tenant_id', true)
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
            WHERE o.org_id = current_setting('app.tenant_id', true)
            GROUP BY c.customer_name
            ORDER BY total DESC
            LIMIT 10
          `;
        }

        const result = await client.query(query);
        const summary = result.rows.map((row) => ({
          key: row.key,
          total: row.total,
        }));

        // Empty-state UX: if no groups found, return explicit message
        // rather than a count-based summary that could leak cross-org data.
        if (summary.length === 0) {
          return {
            content: [{
              type: "text",
              text: NO_SALES_MESSAGE,
            }],
            structuredContent: {
              summary: [],
              group,
            },
          };
        }

        return {
          content: [{ type: "text", text: `Sales summary (${group}): ${summary.length} groups.` }],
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
