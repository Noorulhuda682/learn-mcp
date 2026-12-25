import { McpServer, type ServerNotifier } from "@modelcontextprotocol/server";
import { registerCreateNote } from "./tools/create-note";
import { registerDeleteNote } from "./tools/delete-note";
import { registerGetNote } from "./tools/get-note";
import { registerListNotes } from "./tools/list-notes";
import { registerListCompanyMembers } from "./tools/list-company-members";
import { registerListMyCompanies } from "./tools/list-my-companies";
import { registerGetCompanySettings } from "./tools/get-company-settings";
import { registerUpdateCompanySettings } from "./tools/update-company-settings";
import { registerUpdateCompanyPlaybook } from "./tools/update-company-playbook";
import { registerInviteMember } from "./tools/invite-member";
import { registerRemoveMember } from "./tools/remove-member";
import { registerNoteResource } from "./resources/note-resource";
import { registerUiResources } from "./ui/resources";
import { registerSummarizeNotes } from "./prompts/summarize-notes";
import { registerSkills } from "./skills";
import { registerDescribeSchema } from "./tools/describe-schema";
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question";
import { registerCompareDesigns } from "./tools/compare-designs";
import { registerListOrders } from "./tools/list-orders";
import { registerGetSalesSummary } from "./tools/get-sales-summary";
import { registerCreateOrder } from "./tools/create-order";
import { registerSearchSalesPolicy } from "./tools/search-sales-policy";
import { registerFindProducts } from "./tools/find-products";
import { registerAddPolicyDocument, type PolicyToolEnv } from "./tools/add-policy-document";
import type { Tenant } from "./tenant/tenant";
import type { TenantDatabase } from "./tenant/router";

// Builds a brand-new MCP server for one request. createMcpHandler calls this for every
// request, so nothing one request registers or stores can reach another request.
// The notes themselves are in Workers KV (see src/notes/store.ts), not in this server.
// `notify` is the handler's own notifier. Tools use it to announce changes to the
// resource list; see src/index.ts for why it comes in as an argument.
// `tenant` is the verified user, company, role and tier for this request (see
// src/tenant/tenant.ts). No tool reads a company or user ID from its input.
// `db` is this request's tenant router. Tools call db.withTenant() and never know
// whether the company is on the shared database or its own dedicated one.
// `env` supplies the AI binding for semantic search; tests set
// EMBEDDING_PROVIDER=test so they use the deterministic embedder instead.
// The tenant is re-checked from D1 before consequential actions, so a removed or
// demoted member loses access on their next call.
export function createServer(
  notify: ServerNotifier,
  tenant: Tenant,
  db: TenantDatabase,
  env: PolicyToolEnv,
): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-10", version: "1.0.0" });
  registerListNotes(server, tenant);
  registerGetNote(server, tenant);
  registerCreateNote(server, notify, tenant);
  registerDeleteNote(server, notify, tenant);
  registerListCompanyMembers(server, tenant);
  registerListMyCompanies(server, tenant);
  registerGetCompanySettings(server, tenant, db);
  registerUpdateCompanySettings(server, tenant, db);
  registerUpdateCompanyPlaybook(server, tenant, db);
  registerInviteMember(server, tenant);
  registerRemoveMember(server, tenant);
  registerNoteResource(server, tenant);
  registerUiResources(server);
  registerSkills(server, tenant, db);
  registerSummarizeNotes(server);
  registerDescribeSchema(server, tenant, db);
  registerAnswerBusinessQuestion(server, tenant);
  registerCompareDesigns(server, tenant);
  registerListOrders(server, tenant, db);
  registerGetSalesSummary(server, tenant, db);
  registerCreateOrder(server, notify, tenant, db, env);
  registerSearchSalesPolicy(server, tenant, db, env);
  registerFindProducts(server, tenant, db, env);
  registerAddPolicyDocument(server, tenant, db, env);
  return server;
}
