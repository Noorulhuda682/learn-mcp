import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Tenant } from "../tenant/tenant";

export function registerCompareDesigns(server: McpServer, tenant: Tenant): void {
  server.registerTool(
    "compare_designs",
    {
      title: "Compare schema designs",
      description: "Compare flat/denormalized storage against the normalized 3NF relational schema with RLS.",
      inputSchema: z.object({ focus: z.string().trim().optional() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ focus }) => {
      const text = [
        `Org ${tenant.orgId} — Flat/Denormalized vs. Normalized 3NF + RLS${focus ? ` (${focus})` : ""}:`,
        "1. Redundancy & Updates: Flat repeats customer/category/product attributes; 3NF separates customers, categories, products, orders, and order_items.",
        "2. Integrity: Flat lacks foreign keys across line items; 3NF enforces relational foreign keys and constraints.",
        "3. Tenant Isolation: 3NF scopes by organization ID and enforces Postgres Row-Level Security (RLS).",
        "4. Analytics: 3NF supports clean joins for monthly revenue, category rollups, and repeat-customer queries without double counting.",
      ].join("\n");
      return { content: [{ type: "text", text }] };
    }
  );
}
