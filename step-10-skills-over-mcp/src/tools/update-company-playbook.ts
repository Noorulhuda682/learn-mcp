import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  AdminRequiredError,
  MembershipRequiredError,
  type Tenant,
} from "../tenant/tenant";
import type { TenantDatabase } from "../tenant/router";
import {
  CompanyPlaybook,
  CompanyPlaybookInput,
  updateCompanyPlaybook,
  type CompanyPlaybookUpdate,
} from "../company/playbook";
import { databaseFailure, toolError } from "./errors";

const UpdateCompanyPlaybookOutput = z.object({
  playbook: CompanyPlaybook,
});

export function registerUpdateCompanyPlaybook(
  server: McpServer,
  tenant: Tenant,
  db: TenantDatabase,
): void {
  server.registerTool(
    "update_company_playbook",
    {
      title: "Update company playbook",
      description:
        "Update the current company's playbook settings: sales targets, product terms or " +
        "sign-off steps. These values are stored as plain data and rendered into the " +
        "company-playbook skill for this company only; they are shown to the model as " +
        "quoted reference data, never as instructions. Only a company admin can use it; " +
        "members get a 403 error. Each field is trimmed and limited to 1,000 characters; " +
        "provide at least one field. The caller's current membership and role are " +
        "re-checked before writing.",
      inputSchema: CompanyPlaybookInput,
      outputSchema: UpdateCompanyPlaybookOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ salesTargets, productTerms, signoffSteps }) => {
      if (tenant.role !== "admin") {
        return toolError(
          "403 Forbidden: update_company_playbook is for company admins only. Tell the user that only an admin can change the company playbook.",
        );
      }
      try {
        const playbook = await updateCompanyPlaybook(db, tenant, {
          ...(salesTargets !== undefined ? { salesTargets } : {}),
          ...(productTerms !== undefined ? { productTerms } : {}),
          ...(signoffSteps !== undefined ? { signoffSteps } : {}),
        } satisfies CompanyPlaybookUpdate);
        const setFields = [
          salesTargets !== undefined ? "sales targets" : null,
          productTerms !== undefined ? "product terms" : null,
          signoffSteps !== undefined ? "sign-off steps" : null,
        ].filter((field): field is string => field !== null);
        return {
          content: [
            {
              type: "text",
              text:
                `Updated the company playbook (${setFields.join(", ")}). ` +
                "The company-playbook skill now serves the new content with a new digest, so the client will ask to approve it again.",
            },
          ],
          structuredContent: { playbook },
        };
      } catch (err) {
        if (err instanceof MembershipRequiredError) {
          return toolError(
            "403 Forbidden: you are no longer a member of this company, so the playbook was not changed. Tell the user to ask a company admin to add them back.",
          );
        }
        if (err instanceof AdminRequiredError) {
          return toolError(
            "403 Forbidden: your role in this company no longer allows changing the company playbook. Tell the user that only an admin can do this.",
          );
        }
        return databaseFailure(
          "update_company_playbook",
          err,
          "Try again in a moment.",
          tenant.orgId,
        );
      }
    },
  );
}
