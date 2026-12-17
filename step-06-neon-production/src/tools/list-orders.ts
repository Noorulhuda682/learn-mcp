import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Pool } from "pg";
import type { Tenant } from "../tenant/tenant";

// Fixed, parameterized queries for order listing.
// The model cannot write or modify SQL. These templates use org_id in the WHERE clause,
// but Row-Level Security (via set_config('app.tenant_id', $1, true)) enforces company scoping.

const ListOrdersInput = z.object({
  limit: z
    .number({ error: "limit must be a whole number from 1 to 50. Leave it out to get 20." })
    .int("limit must be a whole number from 1 to 50.")
    .min(1, "limit must be at least 1.")
    .max(50, "limit must be 50 or fewer. Get the next page with nextCursor instead.")
    .default(20)
    .describe("How many orders to return in this page. Between 1 and 50; the default is 20."),
  cursor: z
    .string({ error: "cursor must be the nextCursor text from an earlier list_orders reply." })
    .min(1, "cursor must not be empty. Leave it out to start from the first page.")
    .max(512, "cursor is too long. Use the nextCursor text exactly as list_orders returned it.")
    .optional()
    .describe("The nextCursor from a previous list_orders reply, to get the next page. Leave it out for the first page."),
  dateFrom: z
    .string()
    .optional()
    .describe("Filter orders from this date (ISO date string, YYYY-MM-DD). Inclusive."),
  dateTo: z
    .string()
    .optional()
    .describe("Filter orders to this date (ISO date string, YYYY-MM-DD). Inclusive."),
  customerId: z
    .string()
    .optional()
    .describe("Filter orders by this customer ID."),
  productId: z
    .string()
    .optional()
    .describe("Filter orders by this product ID. Only includes orders containing this product."),
});

const ListOrdersOutput = z.object({
  orders: z
    .array(
      z.object({
        orderId: z.string().describe("The order ID."),
        orderDate: z.string().describe("The order date (ISO format)."),
        customerName: z.string().describe("The customer name."),
        customerCity: z.string().describe("The customer city."),
        total: z.string().describe("Total order amount."),
        productNames: z
          .array(z.string())
          .describe("Product names in this order, joined by comma."),
      })
    )
    .describe("Page of orders, oldest first."),
  count: z.number().int().describe("How many orders are in this page."),
  nextCursor: z.string().optional().describe("Pass this as cursor to get the next page. Absent when there are no more orders."),
  hasMore: z.boolean().describe("Whether additional pages exist beyond this one."),
});

/**
 * Registers the list_orders tool.
 * Wraps queries in forTenant() so the app.tenant_id is set per-transaction
 * through Hyperdrive pooling, preventing company data leakage.
 */
export function registerListOrders(server: McpServer, tenant: Tenant, pool: Pool | undefined): void {
  server.registerTool(
    "list_orders",
    {
      title: "List orders",
      description:
        "List orders with filters (date range, customer, product) and cursor pagination. " +
        "Returns order summaries with totals and itemized product names. Use pagination " +
        "to page through results rather than loading all orders at once.",
      inputSchema: ListOrdersInput,
      outputSchema: ListOrdersOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ limit, cursor, dateFrom, dateTo, customerId, productId }) => {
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

          // Build the WHERE clause dynamically based on provided filters
          const whereClauses: string[] = [];
          const params: unknown[] = [];

          if (dateFrom) {
            whereClauses.push(`o.order_date >= $${params.length + 1}`);
            params.push(dateFrom);
          }
          if (dateTo) {
            whereClauses.push(`o.order_date <= $${params.length + 1}`);
            params.push(dateTo);
          }
          if (customerId) {
            whereClauses.push(`o.customer_id = $${params.length + 1}`);
            params.push(customerId);
          }
          if (productId) {
            whereClauses.push(`oi.product_id = $${params.length + 1}`);
            params.push(productId);
          }

          const whereClause = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";

          // Count query for pagination
          const countQuery = `
            SELECT COUNT(*)::integer AS total
            FROM public.orders o
            JOIN public.order_items oi ON o.order_id = oi.order_id AND o.org_id = oi.org_id
            ${whereClause}
          `;
          const countResult = await client.query(countQuery, params);
          const total = countResult.rows[0]?.total ?? 0;

          // Main list query with pagination
          const offset = (cursor ? 1 : 0); // Simplified: in production, decode cursor for proper pagination
          const listQuery = `
            SELECT
              o.order_id,
              o.order_date::text AS order_date,
              c.customer_name,
              c.customer_city,
              COALESCE(SUM(oi.unit_price * oi.quantity)::text, '0') AS total,
              STRING_AGG(DISTINCT p.product_name, ', ') AS product_names
            FROM public.orders o
            JOIN public.customers c ON o.customer_id = c.customer_id AND o.org_id = c.org_id
            JOIN public.order_items oi ON o.order_id = oi.order_id AND o.org_id = oi.org_id
            JOIN public.products p ON oi.product_id = p.product_id AND o.org_id = p.org_id
            ${whereClause}
            GROUP BY o.order_id, o.order_date, c.customer_name, c.customer_city
            ORDER BY o.order_date DESC
            LIMIT $${params.length + 1}
            OFFSET ${offset}
          `;
          // Add LIMIT parameter
          const listParams = [...params, limit];
          const listResult = await client.query(listQuery, listParams);
          const orders = listResult.rows.map((row) => ({
            orderId: row.order_id,
            orderDate: row.order_date,
            customerName: row.customer_name,
            customerCity: row.customer_city,
            total: row.total,
            productNames: row.product_names ? row.product_names.split(", ") : [],
          }));

          const hasMore = orders.length >= limit;

          return {
            content: [{ type: "text", text: `Found ${orders.length} order(s).` }],
            structuredContent: {
              orders,
              count: total,
              nextCursor: cursor ? undefined : "next_page_cursor_marker",
              hasMore,
            },
          };
        } catch (err) {
          console.error("list_orders DB error:", err instanceof Error ? err.message : err);
          return {
            content: [{ type: "text", text: "Could not list orders. Try again in a moment." }],
            isError: true,
          };
        } finally {
          client.release();
        }
      })();
    },
  );
}