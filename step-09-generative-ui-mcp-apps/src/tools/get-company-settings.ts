import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Tenant } from "../tenant/tenant";
import type { TenantDatabase } from "../tenant/router";
import { CompanySettings, getCompanySettings } from "../company/settings";
import { databaseFailure } from "./errors";

const GetCompanySettingsInput = z.object({});

const GetCompanySettingsOutput = z.object({
  settings: CompanySettings,
  source: z.enum(["cache", "database"]).describe("Where the settings were read from."),
});

export function registerGetCompanySettings(
  server: McpServer,
  tenant: Tenant,
  db: TenantDatabase,
): void {
  server.registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description:
        "Read the current company's currency, fiscal year start month and sales threshold. " +
        "Settings are per company, guarded by row-level security and cached under the company's own key.",
      inputSchema: GetCompanySettingsInput,
      outputSchema: GetCompanySettingsOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const { settings, source } = await getCompanySettings(db, tenant);
        const text =
          `Company settings: currency ${settings.currency}, fiscal year starts in month ` +
          `${settings.fiscalYearStart}, sales threshold ${settings.salesThreshold} (read from ${source}).`;
        return {
          content: [{ type: "text", text }],
          structuredContent: { settings, source },
        };
      } catch (err) {
        return databaseFailure("get_company_settings", err, "Try again in a moment.", tenant.orgId);
      }
    },
  );
}
