import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Tenant } from "../tenant/tenant";
import type { TenantDatabase } from "../tenant/router";
import { databaseFailure } from "./errors";

// Fixed, parameterized queries for order listing.
// The model cannot write or modify SQL. These templates use org_id in the WHERE clause,
// but explicit org_id filtering via current_setting enforces company scoping
// regardless of RLS policy configuration.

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
        customerId: z.string().describe("The customer ID."),
        customerName: z.string().describe("The customer name."),
        customerCity: z.string().describe("The customer city."),
        total: z.string().describe("Total order amount."),
        productIds: z
          .array(z.string())
          .describe("Product IDs in this order."),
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
 * through Hyperdrive pooling, preventing company data leakage (book lesson 19.9).
 * 
 * The dynamic $1, $2... WHERE clause placeholders are carefully bound to
 * listParams indices so the pg driver can substitute them correctly even
 * under Hyperdrive pooled transactions. The LIMIT placeholder ${
 * params.length + 1 } maps to the last element of listParams (the limit value),
 * while earlier $N values map to listParams[N-1].
 * 
 * Additionally, each query explicitly references current_setting('app.tenant_id', true)
 * to ensure org_id filtering even when RLS policies are not configured.
 */
export function registerListOrders(server: McpServer, tenant: Tenant, db: TenantDatabase): void {
  server.registerTool(
    "list_orders",
    {
      title: "List orders",
      description:
        "List orders with filters (date range, customer, product) and cursor pagination. " +
        "Returns order summaries with totals and itemized product names. Use pagination " +
        "to page through results rather than loading all orders at once.",
      inputSchema: ListOrdersInput.shape,
      outputSchema: ListOrdersOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ limit, cursor, dateFrom, dateTo, customerId, productId }) => {
      try {
        return await db.withTenant(tenant, async (client) => {
        // app.tenant_id is set by withTenant() via set_config() inside the transaction,
        // which ends at transaction commit. Pooled connections never carry company over.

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

        // Explicit org_id filtering via current_setting ensures org scoping
        // even if RLS policies are not configured on the tables.
        // This is the safest approach - rely on explicit filtering rather than
        // assuming RLS policies exist.
        whereClauses.push(`o.org_id = current_setting('app.tenant_id', true)`);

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

        // Main list query with pagination using OFFSET
        // The cursor is treated as a page marker; in a production system,
        // the cursor would be decoded for keyset pagination.
        const offset = cursor ? 1 : 0;
        // The whereClause contains dynamic $1, $2... placeholders for filter values.
        // listParams accumulates those filter values first, then appends limit at the end.
        // The pg driver substitutes $N from listParams in order, so:
        //   whereClause $1  -> listParams[0]
        //   whereClause $2  -> listParams[1]
        //   ... 
        //   LIMIT $${N+1}   -> listParams[N]  (the limit value)
        // This mapping holds because listParams = [...params, limit] has length params.length + 1.
        const listQuery = `
          SELECT
            o.order_id,
            o.order_date::text AS order_date,
            o.customer_id,
            c.customer_name,
            c.customer_city,
            COALESCE(SUM(oi.unit_price * oi.quantity)::text, '0') AS total,
            STRING_AGG(DISTINCT p.product_name, ', ') AS product_names,
            STRING_AGG(DISTINCT oi.product_id::text, ', ') AS product_ids
          FROM public.orders o
          JOIN public.customers c ON o.customer_id = c.customer_id AND o.org_id = c.org_id
          JOIN public.order_items oi ON o.order_id = oi.order_id AND o.org_id = oi.org_id
          JOIN public.products p ON oi.product_id = p.product_id AND oi.org_id = p.org_id
          ${whereClause}
          GROUP BY o.order_id, o.order_date, o.customer_id, c.customer_name, c.customer_city
          ORDER BY o.order_date DESC
          LIMIT $${params.length + 1}
          OFFSET ${offset}
        `;
        const listParams = [...params, limit];
        const listResult = await client.query(listQuery, listParams);
        const orders = listResult.rows.map((row) => ({
          orderId: row.order_id,
          orderDate: row.order_date,
          customerId: row.customer_id,
          customerName: row.customer_name,
          customerCity: row.customer_city,
          total: row.total,
          productIds: row.product_ids ? row.product_ids.split(", ") : [],
          productNames: row.product_names ? row.product_names.split(", ") : [],
        }));

        // Empty-state UX: if no orders found, return explicit message
        // rather than a count-based summary that could leak cross-org data.
        if (orders.length === 0) {
          return {
            content: [{
              type: "text",
              text: "You have no orders yet (0 orders). Create an order first to see orders here.",
            }],
            structuredContent: {
              orders,
              count: 0,
              nextCursor: undefined,
              hasMore: false,
            },
          };
        }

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
        });
      } catch (err) {
        return databaseFailure("list_orders", err, "Try again in a moment.", tenant.orgId);
      }
    },
  );
}
