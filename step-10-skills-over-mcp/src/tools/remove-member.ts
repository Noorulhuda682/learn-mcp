import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { AdminRequiredError, type Tenant } from "../tenant/tenant";
import { CompanyActionError, removeMember } from "../company/invitations";
import { serviceFailure, toolError } from "./errors";

const RemoveMemberInput = z.object({
  email: z
    .string()
    .trim()
    .email("Provide a valid email address.")
    .max(254, "email must be 254 characters or fewer.")
    .describe("Email address of the member to remove from this company."),
});

const RemoveMemberOutput = z.object({
  email: z.string().describe("The removed member's email address."),
});

export function registerRemoveMember(server: McpServer, tenant: Tenant): void {
  server.registerTool(
    "remove_member",
    {
      title: "Remove company member",
      description:
        "Remove a member from the current company. Only a company admin can use it; members get a 403 error. " +
        "The removed person loses access on their next call. You cannot remove yourself or the last admin.",
      inputSchema: RemoveMemberInput,
      outputSchema: RemoveMemberOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ email }) => {
      if (tenant.role !== "admin") {
        return toolError(
          "403 Forbidden: remove_member is for company admins only. Tell the user that only an admin can remove members.",
        );
      }
      try {
        const removed = await removeMember(tenant, email);
        return {
          content: [
            {
              type: "text",
              text: `Removed ${removed.email} from the company. They lost access on their next request.`,
            },
          ],
          structuredContent: removed,
        };
      } catch (err) {
        if (err instanceof AdminRequiredError) {
          return toolError(
            "403 Forbidden: your role in this company no longer allows removing members. Tell the user that only an admin can do this.",
          );
        }
        if (err instanceof CompanyActionError) {
          return toolError(err.message);
        }
        return serviceFailure("remove_member", err, "Try again in a moment.", tenant.orgId);
      }
    },
  );
}
