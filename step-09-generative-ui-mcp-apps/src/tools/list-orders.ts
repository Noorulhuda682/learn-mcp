import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { ORDERS_TABLE_URI } from "../ui/resources";
import type { Tenant } from "../tenant/tenant";
import type { TenantDatabase } from "../tenant/router";
import { databaseFailure, toolError } from "./errors";

// Fixed, parameterized queries for order listing. The model cannot write or
// modify SQL. The company always comes from the verified tenant, and every
// query sets AND checks app.tenant_id so RLS and explicit filtering agree.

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
    .describe(
      "The nextCursor from a previous list_orders reply, to get the next page. Leave it out for the first page.",
    ),
  dateFrom: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "dateFrom must be an ISO date such as 2026-01-31.")
    .optional()
    .describe("Filter orders from this date (ISO date string, YYYY-MM-DD). Inclusive."),
  dateTo: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "dateTo must be an ISO date such as 2026-01-31.")
    .optional()
    .describe("Filter orders to this date (ISO date string, YYYY-MM-DD). Inclusive."),
  customerId: z
    .string()
    .trim()
    .min(1, "customerId must not be empty.")
    .max(50, "customerId is too long.")
    .optional()
    .describe("Filter orders by this customer ID."),
  productId: z
    .string()
    .trim()
    .min(1, "productId must not be empty.")
    .max(50, "productId is too long.")
    .optional()
    .describe("Filter orders by this product ID. Only includes orders containing this product."),
});

const ListOrdersOutput = z.object({
  orders: z
    .array(
      z.object({
        orderId: z.string().describe("The order ID."),
        orderDate: z.string().describe("The order date (YYYY-MM-DD)."),
        customerId: z.string().describe("The customer ID."),
        customerName: z.string().describe("The customer name."),
        customerCity: z.string().describe("The customer city."),
        total: z.string().describe("Total order amount as a decimal string."),
        productIds: z.array(z.string()).describe("Product IDs in this order."),
        productNames: z
          .array(z.string())
          .describe("Product names in this order, in the same order as productIds."),
      }),
    )
    .describe("Page of orders, newest first. At most limit items."),
  count: z.number().int().describe("How many orders are in this page."),
  nextCursor: z
    .string()
    .optional()
    .describe("Pass this as cursor to get the next page. Absent when there are no more orders."),
  hasMore: z.boolean().describe("Whether additional pages exist beyond this one."),
});

type OrderQueryRow = {
  order_id: string;
  order_date: string;
  customer_id: string;
  customer_name: string;
  customer_city: string;
  total: string;
  product_ids: string[] | null;
  product_names: string[] | null;
};

// Opaque, offset-based page cursor. It carries no company data: the tenant is
// always taken from the verified request, never from the cursor or arguments.
const CURSOR_PREFIX = "v1:";

function encodeCursor(offset: number): string {
  return btoa(`${CURSOR_PREFIX}${offset}`);
}

function decodeCursor(cursor: string): number | null {
  try {
    const decoded = atob(cursor);
    if (!decoded.startsWith(CURSOR_PREFIX)) return null;
    const digits = decoded.slice(CURSOR_PREFIX.length);
    if (!/^\d+$/.test(digits)) return null;
    const offset = Number(digits);
    return Number.isSafeInteger(offset) && offset >= 0 ? offset : null;
  } catch {
    return null;
  }
}

/**
 * Registers the list_orders tool.
 * Wraps queries in db.withTenant() so app.tenant_id is set per transaction
 * through Hyperdrive pooling, preventing company data leakage (book lesson 19.9).
 * The tool is linked to the OrdersTable widget, while always returning a short
 * text summary and structured data for clients that render text only.
 */
export function registerListOrders(server: McpServer, tenant: Tenant, db: TenantDatabase): void {
  registerAppTool(
    server,
    "list_orders",
    {
      title: "List orders",
      description:
        "Show this company's individual orders as a table, with optional filters (date range, " +
        "customer, product) and cursor pagination. Choose list_orders when the user asks to see, " +
        "list, browse or filter individual orders or order history (for example \"show recent " +
        "orders\", \"orders for this customer\" or \"orders in January\"). It renders the " +
        "OrdersTable widget in MCP Apps hosts and also returns a concise text summary plus " +
        "structured orders, nextCursor and hasMore for text-only clients. Do not use it for " +
        "aggregated sales totals, revenue trends or breakdowns (use get_sales_summary) or for " +
        "placing a new order (use create_order). Read-only; results come only from the " +
        "signed-in user's company.",
      inputSchema: ListOrdersInput,
      outputSchema: ListOrdersOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: ORDERS_TABLE_URI } },
    },
    async ({ limit, cursor, dateFrom, dateTo, customerId, productId }) => {
      const offset = cursor === undefined ? 0 : decodeCursor(cursor);
      if (offset === null) {
        return toolError(
          "cursor is not valid. Leave it out to start from the first page, or pass the nextCursor value exactly as list_orders returned it.",
        );
      }

      const hasFilters = Boolean(dateFrom || dateTo || customerId || productId);

      try {
        return await db.withTenant(tenant, async (client) => {
          // app.tenant_id is set by withTenant() via set_config() inside the
          // transaction, which ends at commit. Pooled connections never carry
          // one company's setting to the next request.
          const whereClauses: string[] = [
            "o.org_id = current_setting('app.tenant_id', true)",
          ];
          const params: unknown[] = [];

          if (dateFrom) {
            whereClauses.push(`o.order_date >= $${params.length + 1}::date`);
            params.push(dateFrom);
          }
          if (dateTo) {
            whereClauses.push(`o.order_date <= $${params.length + 1}::date`);
            params.push(dateTo);
          }
          if (customerId) {
            whereClauses.push(`o.customer_id = $${params.length + 1}`);
            params.push(customerId);
          }
          if (productId) {
            // EXISTS keeps each matching order's full total and item list
            // instead of restricting the main join to just the filtered product.
            whereClauses.push(
              `EXISTS (
                 SELECT 1
                 FROM public.order_items oi_filter
                 WHERE oi_filter.order_id = o.order_id
                   AND oi_filter.org_id = o.org_id
                   AND oi_filter.product_id = $${params.length + 1}
               )`,
            );
            params.push(productId);
          }

          const limitPlaceholder = `$${params.length + 1}`;
          const offsetPlaceholder = `$${params.length + 2}`;
          const listQuery = `
            SELECT
              o.order_id,
              o.order_date::text AS order_date,
              o.customer_id,
              c.customer_name,
              c.customer_city,
              COALESCE(SUM(oi.unit_price * oi.quantity)::text, '0') AS total,
              ARRAY_AGG(p.product_name ORDER BY p.product_name) AS product_names,
              ARRAY_AGG(oi.product_id::text ORDER BY p.product_name) AS product_ids
            FROM public.orders o
            JOIN public.customers c
              ON c.customer_id = o.customer_id AND c.org_id = o.org_id
            JOIN public.order_items oi
              ON oi.order_id = o.order_id AND oi.org_id = o.org_id
            JOIN public.products p
              ON p.product_id = oi.product_id AND p.org_id = oi.org_id
            WHERE ${whereClauses.join(" AND ")}
            GROUP BY o.org_id, o.order_id, o.order_date, o.customer_id, c.customer_name, c.customer_city
            ORDER BY o.order_date DESC, o.order_id DESC
            LIMIT ${limitPlaceholder}
            OFFSET ${offsetPlaceholder}
          `;

          // Ask for one extra row so hasMore is known without a second query.
          const listParams = [...params, limit + 1, offset];
          const listResult = await client.query<OrderQueryRow>(listQuery, listParams);
          const hasMore = listResult.rows.length > limit;
          const pageRows = listResult.rows.slice(0, limit);
          const orders = pageRows.map((row) => ({
            orderId: row.order_id,
            orderDate: row.order_date,
            customerId: row.customer_id,
            customerName: row.customer_name,
            customerCity: row.customer_city,
            total: row.total,
            productIds: row.product_ids ?? [],
            productNames: row.product_names ?? [],
          }));

          if (orders.length === 0) {
            const text =
              offset > 0
                ? "No more orders on this page."
                : hasFilters
                  ? "No orders matched these filters (0 orders)."
                  : "You have no orders yet (0 orders). Create an order first to see orders here.";
            return {
              content: [{ type: "text", text }],
              structuredContent: {
                orders: [],
                count: 0,
                hasMore: false,
              },
            };
          }

          const nextCursor = hasMore ? encodeCursor(offset + orders.length) : undefined;
          const lines = orders.map((order) => {
            const products =
              order.productNames.length > 0
                ? ` · ${order.productNames.join(", ")}`
                : "";
            return `- ${order.orderDate} · ${order.customerName} (${order.customerId}) · $${order.total} · order ${order.orderId}${products}`;
          });
          const summary = [
            `Found ${orders.length} order(s).`,
            ...lines,
            ...(nextCursor
              ? [`More orders are available. Next page cursor: ${nextCursor}`]
              : []),
          ].join("\n");

          return {
            content: [{ type: "text", text: summary }],
            structuredContent: {
              orders,
              count: orders.length,
              ...(nextCursor ? { nextCursor } : {}),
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
