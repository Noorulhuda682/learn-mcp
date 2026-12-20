import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { AdminRequiredError, type Tenant } from "../tenant/tenant";
import type { TenantDatabase } from "../tenant/router";
import { CompanySettings, CompanySettingsUpdate, updateCompanySettings } from "../company/settings";
import { serviceFailure, toolError } from "./errors";

const UpdateCompanySettingsInput = z
  .object({
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/, "currency must be a three-letter uppercase ISO code, such as USD.")
      .optional()
      .describe("Three-letter uppercase ISO 4217 currency code, such as USD or EUR."),
    fiscalYearStart: z
      .number()
      .int("fiscalYearStart must be a whole month number from 1 to 12.")
      .min(1, "fiscalYearStart must be between 1 and 12.")
      .max(12, "fiscalYearStart must be between 1 and 12.")
      .optional()
      .describe("Month the fiscal year starts, 1 (January) to 12 (December)."),
    salesThreshold: z
      .number()
      .min(0, "salesThreshold must be zero or more.")
      .max(1_000_000_000, "salesThreshold must be 1 billion or less.")
      .optional()
      .describe("Sales threshold in the company currency, zero or more."),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    message: "Provide at least one of currency, fiscalYearStart or salesThreshold.",
  });

const UpdateCompanySettingsOutput = z.object({
  settings: CompanySettings,
});

export function registerUpdateCompanySettings(
  server: McpServer,
  tenant: Tenant,
  db: TenantDatabase,
): void {
  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description:
        "Update the current company's currency, fiscal year start or sales threshold. " +
        "Only a company admin can use it; members get a 403 error. Updates are stored in " +
        "the company's database under row-level security and clear the company's settings cache.",
      inputSchema: UpdateCompanySettingsInput,
      outputSchema: UpdateCompanySettingsOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ currency, fiscalYearStart, salesThreshold }) => {
      if (tenant.role !== "admin") {
        return toolError(
          "403 Forbidden: update_company_settings is for company admins only. Tell the user that only an admin can change company settings.",
        );
      }
      try {
        const settings = await updateCompanySettings(db, tenant, {
          ...(currency !== undefined ? { currency } : {}),
          ...(fiscalYearStart !== undefined ? { fiscalYearStart } : {}),
          ...(salesThreshold !== undefined ? { salesThreshold } : {}),
        } satisfies CompanySettingsUpdate);
        return {
          content: [
            {
              type: "text",
              text:
                `Updated company settings: currency ${settings.currency}, fiscal year starts in month ` +
                `${settings.fiscalYearStart}, sales threshold ${settings.salesThreshold}.`,
            },
          ],
          structuredContent: { settings },
        };
      } catch (err) {
        if (err instanceof AdminRequiredError) {
          return toolError(
            "403 Forbidden: your role in this company no longer allows changing company settings. Tell the user that only an admin can do this.",
          );
        }
        return serviceFailure("update_company_settings", err, "Try again in a moment.", tenant.orgId);
      }
    },
  );
}
