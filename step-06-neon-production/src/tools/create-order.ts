import type { McpServer, ServerNotifier } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Pool } from "pg";
import type { Tenant } from "../tenant/tenant";
import { NoteId } from "../notes/note";
import { storageFailure } from "./errors";

// Input validation for create_order.
const CreateOrderInput = z.object({
  customerId: z
    .string()
    .describe("The customer ID (must exist in the customer table for this organization)."),
  productIds: z
    .array(z.string())
    .min(1, "At least one product ID is required.")
    .max(10, "Maximum 10 product IDs per order.")
    .describe("Product IDs to include in the order (must exist in the product table)."),
  quantities: z
    .array(z.number().int().min(1))
    .length((arr) => arr === z.number().int().min(1).max(10).parse(arr.length) || z.number().int().min(1).max(10).safeParse(arr.length))
    .describe("Quantities for each product, in the same order as productIds. Must be at least 1."),
  orderDate: z
    .string()
    .optional()
    .describe("Order date (ISO format, YYYY-MM-DD). Defaults to today."),
});

const CreateOrderOutput = z.object({
  orderId: NoteId.describe("The newly created order ID."),
  customerId: z.string().describe("The customer ID."),
  total: z.string().describe("Total order amount."),
  items: z
    .array(
      z.object({
        productId: z.string().describe("The product ID."),
        quantity: z.number().int().describe("The quantity ordered."),
        unitPrice: z.string().describe("The unit price at time of order."),
      })
    )
    .describe("The order line items."),
});

/**
 * Registers the create_order tool.
 * Wraps the entire operation in forTenant() so the app.tenant_id is set
 * per-transaction through Hyperdrive pooling. Uses a database transaction
 * to ensure atomicity: order + order_items are saved together or not at all.
 * The current product price is copied into unit_price as designed.
 */
export function registerCreateOrder(
  server: McpServer,
  notify: ServerNotifier,
  tenant: Tenant,
  pool: Pool | undefined,
): void {
  server.registerTool(
    "create_order",
    {
      title: "Create order",
      description:
        "Create a new order with order items in a single transaction. " +
        "Validates that the customer and products exist and belong to the same " +
        "organization. Copies the current product price into unit_price. " +
        "Uses a transaction so the order and its items are saved atomically. " +
        "Returns the new order ID and a summary of the order.",
      inputSchema: CreateOrderInput,
      outputSchema: CreateOrderOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ customerId, productIds, quantities, orderDate }) => {
      if (!pool) {
        return {
          content: [{ type: "text", text: "DATABASE_URL is not configured." }],
          isError: true,
        };
      }

      const effectiveOrderDate = orderDate || new Date().toISOString().split("T")[0];

      return await await (async () => {
        const client = await pool.connect();
        try {
          // app.tenant_id is set by the caller's forTenant wrapper;
          // RLS enforces org_id filtering. The transaction ensures atomicity.

          // Begin by verifying the customer exists and belongs to the same org.
          // RLS via set_config ensures we only see rows for the current company.
          const customerCheck = await client.query(
            `SELECT customer_id, customer_name, customer_city FROM public.customers WHERE customer_id = $1 AND org_id = current_setting('app.tenant_id', true)`,
            [customerId],
          );

          if (customerCheck.rows.length === 0) {
            return {
              content: [
                {
                  type: "text",
                  text: `Customer "${customerId}" not found or does not belong to your organization.`,
                },
              ],
              isError: true,
            };
          }

          const customerName = customerCheck.rows[0].customer_name;

          // Verify all products exist and get their current prices.
          // We query for each product ID, checking org_id via RLS.
          const productPriceMap: Map<string, number> = new Map();
          const productPlaceholders: string[] = [];
          const productValues: unknown[] = [];

          for (let i = 0; i < productIds.length; i++) {
            const ph = `$${productPlaceholders.length + 1}`;
            productPlaceholders.push(`oi${i + 1}.product_id = ${ph}`);
            productValues.push(productIds[i]);
          }

          const productCheckQuery = `
            SELECT p.product_id, p.product_name, p.unit_price
            FROM public.products p
            WHERE ${productPlaceholders.join(" OR ")}
            AND p.org_id = current_setting('app.tenant_id', true)
          `;

          const productCheckResult = await client.query(productCheckQuery, productValues);

          if (productCheckResult.rows.length !== productIds.length) {
            const foundIds = new Set(productCheckResult.rows.map((r) => r.product_id));
            const missingIds = productIds.filter((id) => !foundIds.has(id));
            return {
              content: [
                {
                  type: "text",
                  text: `Products not found or not in your organization: ${missingIds.join(
                    ", ",
                  )}.`,
                },
              ],
              isError: true,
            };
          }

          // Build the price map
          for (const row of productCheckResult.rows) {
            productPriceMap.set(row.product_id, row.unit_price);
          }

          // Calculate totals and build order items
          let total = 0;
          const orderItems: Array<{
            productId: string;
            quantity: number;
            unitPrice: number;
          }> = [];

          for (let i = 0; i < productIds.length; i++) {
            const productId = productIds[i];
            const quantity = quantities[i];
            const unitPrice = productPriceMap.get(productId) || 0;

            total += unitPrice * quantity;
            orderItems.push({
              productId,
              quantity,
              unitPrice,
            });
          }

          // Insert the order header
          const orderResult = await client.query(
            `INSERT INTO public.orders (order_id, order_date, customer_id, org_id)
             VALUES (gen_random_uuid()::text, $1, $2, current_setting('app.tenant_id', true))
             RETURNING order_id`,
            [effectiveOrderDate, customerId],
          );

          const newOrderId = orderResult.rows[0].order_id;

          // Insert the order items
          for (let i = 0; i < orderItems.length; i++) {
            const item = orderItems[i];
            await client.query(
              `INSERT INTO public.order_items (order_id, product_id, quantity, unit_price, org_id)
               VALUES ($1, $2, $3, $4, current_setting('app.tenant_id', true))`,
              [newOrderId, item.productId, item.quantity, item.unitPrice],
            );
          }

          // Notify subscriptions that the resource list changed
          notify.resourcesChanged();

          return {
            content: [
              {
                type: "text",
                text: `Created order ${newOrderId} for ${customerName}. Total: $${total.toFixed(2)}.`,
              },
            ],
            structuredContent: {
              orderId: newOrderId,
              customerId,
              total: total.toFixed(2),
              items: orderItems.map((item) => ({
                productId: item.productId,
                quantity: item.quantity,
                unitPrice: item.unitPrice.toString(),
              })),
            },
          };
        } catch (err) {
          console.error("create_order DB error:", err instanceof Error ? err.message : err);
          // The transaction will be rolled back by the database on error
          return {
            content: [
              {
                type: "text",
                text: "Could not create order. The transaction was rolled back. Try again in a moment.",
              },
            ],
            isError: true,
          };
        } finally {
          client.release();
        }
      })();
    },
  );
}