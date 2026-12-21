import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Tenant } from "../tenant/tenant";
import { listCompanyMembers, NotAnAdminError } from "../tenant/members";
import { storageFailure, toolError } from "./errors";

// No inputs. The company comes from the verified token, never from the model, so a
// model cannot ask for another company's members by name or ID.
const ListCompanyMembersInput = z.object({});

const CompanyMemberSchema = z.object({
  userId: z.string().describe("The member's user ID."),
  name: z.string().describe("The member's name."),
  email: z.string().describe("The member's email address."),
  role: z.enum(["admin", "member"]).describe("The member's role in this company."),
});

const ListCompanyMembersOutput = z.object({
  members: z.array(CompanyMemberSchema).describe("Everyone in this company, by name."),
  count: z.number().int().describe("How many members are listed."),
});

export function registerListCompanyMembers(server: McpServer, tenant: Tenant): void {
  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List everyone in the user's company with their name, email and role (admin or member). Only company admins can use it: for anyone else it returns a 403 error, so tell the user that only an admin can see the member list. Use it when an admin asks who is in the company.",
      inputSchema: ListCompanyMembersInput,
      outputSchema: ListCompanyMembersOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      // The per-request role check has already run. This check is what the tool
      // promises: a member gets a clear 403, not an empty list.
      if (tenant.role !== "admin") {
        return toolError(
          "403 Forbidden: list_company_members is for company admins only. Your role in this company is member, so you cannot see the member list. Tell the user that only an admin can do this.",
        );
      }

      let members;
      try {
        members = await listCompanyMembers(tenant);
      } catch (err) {
        if (err instanceof NotAnAdminError) {
          return toolError(
            "403 Forbidden: your role in this company changed, so you can no longer see the member list. Tell the user that only an admin can do this.",
          );
        }
        return storageFailure("list_company_members", err, "Try again in a moment.", tenant.orgId);
      }

      const text =
        members.length === 0
          ? "No members found."
          : `${members.length} member(s):\n` + members.map((m) => `- ${m.name} <${m.email}> (${m.role})`).join("\n");
      return {
        content: [{ type: "text", text }],
        structuredContent: { members, count: members.length },
      };
    },
  );
}
