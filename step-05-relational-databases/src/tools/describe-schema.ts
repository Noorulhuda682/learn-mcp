import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Pool } from "pg";
import type { Tenant } from "../tenant/tenant";

export function registerDescribeSchema(server: McpServer, tenant: Tenant, pool: Pool | undefined): void {
  server.registerTool(
    "describe_schema",
    {
      title: "Describe relational schema",
      description: "Inspect the normalized 3NF relational database tables, columns, and Row-Level Security status.",
      inputSchema: z.object({ table: z.string().trim().optional() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ table }) => {
      if (!pool) return { content: [{ type: "text", text: "DATABASE_URL is not configured." }], isError: true };
      const client = await pool.connect();
      try {
        await client.query("SELECT set_config('app.current_org_id', $1, true)", [tenant.orgId]);
        const rlsRes = await client.query<{ tablename: string; rowsecurity: boolean }>(
          "SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename"
        );
        const colsRes = await client.query<{ table_name: string; column_name: string; data_type: string; is_nullable: string }>(
          `SELECT table_name, column_name, data_type, is_nullable
           FROM information_schema.columns
           WHERE table_schema = 'public' ${table ? "AND table_name = $1" : ""}
           ORDER BY table_name, ordinal_position`,
          table ? [table] : []
        );
        const rls = rlsRes.rows.filter((r) => r.rowsecurity).map((r) => r.tablename).join(", ");
        const lines = colsRes.rows.map((c) => `- ${c.table_name}.${c.column_name} (${c.data_type}, ${c.is_nullable === "YES" ? "nullable" : "not null"})`);
        return {
          content: [{ type: "text", text: `RLS enabled: ${rls || "none"}\n${lines.join("\n")}` }],
        };
      } finally {
        client.release();
      }
    }
  );
}
