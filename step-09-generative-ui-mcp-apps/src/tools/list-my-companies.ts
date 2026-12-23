import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Tenant } from "../tenant/tenant";
import { listMyCompanies } from "../company/directory";
import { serviceFailure } from "./errors";

const ListMyCompaniesInput = z.object({});

const CompanySchema = z.object({
  id: z.string().describe("The company ID. Use it to recognize the company, not as a tool argument."),
  name: z.string().describe("The company's display name."),
  active: z.boolean().describe("Whether this is the company the current connection acts for."),
});

const ListMyCompaniesOutput = z.object({
  companies: z.array(CompanySchema).describe("Companies the signed-in user belongs to."),
  count: z.number().int().describe("How many companies are listed."),
});

export function registerListMyCompanies(server: McpServer, tenant: Tenant): void {
  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "List the companies the signed-in user belongs to and mark the one this connection is acting for. " +
        "To work in another company, reconnect and pick that company; no tool can switch the company for a token.",
      inputSchema: ListMyCompaniesInput,
      outputSchema: ListMyCompaniesOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const companies = await listMyCompanies(tenant);
        const text =
          companies.length === 0
            ? "You do not belong to any company."
            : `You belong to ${companies.length} company(ies):\n` +
              companies
                .map(
                  (company) =>
                    `- ${company.name} (${company.id})${company.active ? " — active for this connection" : ""}`,
                )
                .join("\n");
        return {
          content: [{ type: "text", text }],
          structuredContent: { companies, count: companies.length },
        };
      } catch (err) {
        return serviceFailure("list_my_companies", err, "Try again in a moment.", tenant.orgId);
      }
    },
  );
}
