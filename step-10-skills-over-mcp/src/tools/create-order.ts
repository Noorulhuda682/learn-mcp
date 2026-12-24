import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer, ServerNotifier } from "@modelcontextprotocol/server";
import { z } from "zod";
import { ORDER_FORM_URI } from "../ui/resources";
import { currentRole, type Tenant } from "../tenant/tenant";
import type { TenantDatabase } from "../tenant/router";
import { databaseFailure, toolError } from "./errors";

// The env create_order reads to re-check the caller's current role. The auth
// database is optional in the type because tests and local tools can build a
// server without a binding; the handler refuses clearly when it is missing.
export type CreateOrderToolEnv = { AUTH_DB?: D1Database };

// Input validation for create_order. The company and user come only from the
// verified tenant, never from this input.
const CreateOrderInput = z
  .object({
    customerId: z
      .string({ error: "customerId is required." })
      .trim()
      .min(1, "customerId is required.")
      .max(50, "customerId must be 50 characters or fewer.")
      .describe("The customer ID (must exist in the customer table for this company)."),
    productIds: z
      .array(
        z
          .string({ error: "Each product ID must be text." })
          .trim()
          .min(1, "Product IDs must not be empty.")
          .max(50, "Each product ID must be 50 characters or fewer."),
      )
      .min(1, "At least one product ID is required.")
      .max(10, "Maximum 10 product IDs per order.")
      .describe(
        "Product IDs to include in the order (must exist in the product table for this company). Each ID may appear once.",
      ),
    quantities: z
      .array(
        z
          .number({ error: "Each quantity must be a whole number of 1 or more." })
          .int("Each quantity must be a whole number of 1 or more.")
          .min(1, "Each quantity must be at least 1."),
      )
      .describe("Quantities for each product, in the same order as productIds. Each must be at least 1."),
    orderDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "orderDate must be an ISO date such as 2026-01-31.")
      .optional()
      .describe("Order date (ISO format, YYYY-MM-DD). Defaults to today."),
  })
  .refine((value) => value.quantities.length === value.productIds.length, {
    message: "Provide one quantity for each product ID, in the same order.",
    path: ["quantities"],
  })
  .refine((value) => new Set(value.productIds).size === value.productIds.length, {
    message: "Product IDs must not repeat in one order.",
    path: ["productIds"],
  });

const CreateOrderOutput = z.object({
  orderId: z.string().describe("The newly created order ID."),
  customerId: z.string().describe("The customer ID."),
  total: z.string().describe("Total order amount as a decimal string."),
  items: z
    .array(
      z.object({
        productId: z.string().describe("The product ID."),
        quantity: z.number().int().describe("The quantity ordered."),
        unitPrice: z.string().describe("The unit price at time of order, as a decimal string."),
      }),
    )
    .describe("The order line items."),
});

const ADMIN_REQUIRED_MESSAGE =
  "403 Forbidden: create_order is for company admins only. Tell the user that only a company admin can create orders in this company.";

const MEMBERSHIP_REQUIRED_MESSAGE =
  "403 Forbidden: you are no longer a member of this company, so create_order was refused. Tell the user to ask a company admin to add them back.";

/**
 * Registers the create_order tool and links it to the OrderForm widget.
 * The caller's current membership and role are re-read from D1 right before
 * the write, so a removed or demoted user cannot create an order with an
 * earlier token. The order and its items are written atomically inside one
 * tenant-scoped transaction, and the resource list is notified only after
 * the commit succeeds.
 */
export function registerCreateOrder(
  server: McpServer,
  notify: ServerNotifier,
  tenant: Tenant,
  db: TenantDatabase,
  env: CreateOrderToolEnv,
): void {
  registerAppTool(
    server,
    "create_order",
    {
      title: "Create order",
      description:
        "Open the OrderForm widget to enter and place a new order for this company. Choose " +
        "create_order when the user wants to create or place a new order, or to open or fill in " +
        "an order-entry form for a customer and products; the widget lets the user enter or " +
        "adjust the customer ID, product IDs, quantities and optional order date, and submits " +
        "them back by calling create_order. Do not use it to browse existing orders (use " +
        "list_orders) or to analyze sales totals and trends (use get_sales_summary). Write " +
        "operation: only a company admin can create orders, and the caller's current membership " +
        "and role are re-checked live before any write, so non-admins get a 403 error and no " +
        "order is saved. Validates that the customer and products belong to the same company, " +
        "snapshots current product prices, and saves the order and its items atomically. " +
        "Returns the new order ID, total and items.",
      inputSchema: CreateOrderInput,
      outputSchema: CreateOrderOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri: ORDER_FORM_URI } },
    },
    async ({ customerId, productIds, quantities, orderDate }) => {
      if (!env.AUTH_DB) {
        return toolError(
          "create_order could not verify your role in this company because the auth database is not configured. Tell the user an administrator must provision it before this can work.",
        );
      }

      try {
        // Authority is re-checked against D1 right before the write, never
        // trusting the role captured when the request started. A removed
        // member (null) or a demoted admin (member) is refused here.
        const role = await currentRole(env.AUTH_DB, tenant.userId, tenant.orgId);
        if (role === null) return toolError(MEMBERSHIP_REQUIRED_MESSAGE);
        if (role !== "admin") return toolError(ADMIN_REQUIRED_MESSAGE);

        const effectiveOrderDate = orderDate || new Date().toISOString().split("T")[0];
        let created = false;

        const result = await db.withTenant(tenant, async (client) => {
          // app.tenant_id is set by withTenant() via set_config() inside the
          // transaction, which ends at commit. Pooled connections never carry
          // one company's setting to the next request.

          // Verify the customer exists and belongs to the same company.
          // RLS via set_config plus the explicit org check scope the lookup.
          const customerCheck = await client.query<{
            customer_id: string;
            customer_name: string;
          }>(
            `SELECT customer_id, customer_name
               FROM public.customers
              WHERE customer_id = $1
                AND org_id = current_setting('app.tenant_id', true)`,
            [customerId],
          );

          if (customerCheck.rows.length === 0) {
            return toolError(
              `Customer "${customerId}" not found or does not belong to your organization.`,
            );
          }

          const customerName = customerCheck.rows[0].customer_name;

          // Verify every product exists in this company and read its current price.
          const productPlaceholders: string[] = [];
          const productValues: unknown[] = [];
          for (const productId of productIds) {
            productValues.push(productId);
            productPlaceholders.push(`p.product_id = $${productValues.length}`);
          }

          const productCheckQuery = `
            SELECT p.product_id, p.product_name, p.unit_price::text AS unit_price
            FROM public.products p
            WHERE (${productPlaceholders.join(" OR ")})
              AND p.org_id = current_setting('app.tenant_id', true)
          `;

          const productCheckResult = await client.query<{
            product_id: string;
            product_name: string;
            unit_price: string;
          }>(productCheckQuery, productValues);

          const priceByProduct = new Map(
            productCheckResult.rows.map((row) => [row.product_id, row.unit_price]),
          );
          const missingIds = productIds.filter((id) => !priceByProduct.has(id));
          if (missingIds.length > 0) {
            return toolError(
              `Products not found or not in your organization: ${missingIds.join(", ")}.`,
            );
          }

          // Calculate totals and build order items from the current prices.
          let total = 0;
          const orderItems: Array<{
            productId: string;
            quantity: number;
            unitPrice: string;
          }> = [];

          for (let index = 0; index < productIds.length; index++) {
            const productId = productIds[index];
            const quantity = quantities[index];
            const unitPrice = priceByProduct.get(productId) ?? "0";
            total += Number(unitPrice) * quantity;
            orderItems.push({ productId, quantity, unitPrice });
          }

          // Insert the order header.
          const orderResult = await client.query<{ order_id: string }>(
            `INSERT INTO public.orders (order_id, order_date, customer_id, org_id)
             VALUES (gen_random_uuid()::text, $1, $2, current_setting('app.tenant_id', true))
             RETURNING order_id`,
            [effectiveOrderDate, customerId],
          );
          const newOrderId = orderResult.rows[0].order_id;

          // Insert the order items in the same transaction.
          for (const item of orderItems) {
            await client.query(
              `INSERT INTO public.order_items (order_id, product_id, quantity, unit_price, org_id)
               VALUES ($1, $2, $3, $4, current_setting('app.tenant_id', true))`,
              [newOrderId, item.productId, item.quantity, item.unitPrice],
            );
          }

          created = true;
          return {
            content: [
              {
                type: "text" as const,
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
                unitPrice: item.unitPrice,
              })),
            },
          };
        });

        // Announce the new order only after the transaction has committed.
        if (created) notify.resourcesChanged();
        return result;
      } catch (err) {
        return databaseFailure("create_order", err, "Try again in a moment.", tenant.orgId);
      }
    },
  );
}
