import { McpServer, type ServerNotifier } from "@modelcontextprotocol/server";
import { registerCreateNote } from "./tools/create-note";
import { registerDeleteNote } from "./tools/delete-note";
import { registerGetNote } from "./tools/get-note";
import { registerListNotes } from "./tools/list-notes";
import { registerListCompanyMembers } from "./tools/list-company-members";
import { registerNoteResource } from "./resources/note-resource";
import { registerSummarizeNotes } from "./prompts/summarize-notes";
import { registerDescribeSchema } from "./tools/describe-schema";
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question";
import { registerCompareDesigns } from "./tools/compare-designs";
import { registerListOrders } from "./tools/list-orders";
import { registerGetSalesSummary } from "./tools/get-sales-summary";
import { registerCreateOrder } from "./tools/create-order";
import type { Pool } from "pg";
import type { Tenant } from "./tenant/tenant";

// Builds a brand-new MCP server for one request. createMcpHandler calls this for every
// request, so nothing one request registers or stores can reach another request.
// The notes themselves are in Workers KV (see src/notes/store.ts), not in this server.
// `notify` is the handler's own notifier. Tools use it to announce changes to the
// resource list; see src/index.ts for why it comes in as an argument.
// `tenant` is the verified user, company and role for this request (see src/tenant/tenant.ts).
// `pool` is an optional pg pool from the DATABASE_URL env var (routed through Hyperdrive).
// Every tool and resource gets it, so no tool ever needs to create its own connection.
// Every tool and resource gets a `Tenant` object (`{ userId, orgId, role }`) — no tool
// ever reads a company or user ID from its input. The tenant is always re-checked from D1
// before consequential actions, so a removed or demoted member loses access on their next call.
export function createServer(
  notify: ServerNotifier,
  tenant: Tenant,
  pool?: Pool,
): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-06", version: "1.0.0" });
  registerListNotes(server, tenant);
  registerGetNote(server, tenant);
  registerCreateNote(server, notify, tenant);
  registerDeleteNote(server, notify, tenant);
  registerListCompanyMembers(server, tenant);
  registerNoteResource(server, tenant);
  registerSummarizeNotes(server);
  registerDescribeSchema(server, tenant, pool);
  registerAnswerBusinessQuestion(server, tenant, pool);
  registerCompareDesigns(server, tenant);
  registerListOrders(server, tenant, pool);
  registerGetSalesSummary(server, tenant, pool);
  registerCreateOrder(server, notify, tenant, pool);
  return server;
}