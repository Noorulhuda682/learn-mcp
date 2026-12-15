import { McpServer, type ServerNotifier } from "@modelcontextprotocol/server";
import { registerCreateNote } from "./tools/create-note";
import { registerDeleteNote } from "./tools/delete-note";
import { registerGetNote } from "./tools/get-note";
import { registerListNotes } from "./tools/list-notes";
import { registerListCompanyMembers } from "./tools/list-company-members";
import { registerNoteResource } from "./resources/note-resource";
import { registerSummarizeNotes } from "./prompts/summarize-notes";
import type { Tenant } from "./tenant/tenant";

// Builds a brand-new MCP server for one request. createMcpHandler calls this for every
// request, so nothing one request registers or stores can reach another request.
// The notes themselves are in Workers KV (see src/notes/store.ts), not in this server.
// `notify` is the handler's own notifier. Tools use it to announce changes to the
// resource list; see index.ts for why it comes in as an argument.
// `tenant` is the verified user, company and role for this request (see src/tenant/tenant.ts).
// Every tool and resource gets it, so no tool needs a user or company ID from its input.
export function createServer(notify: ServerNotifier, tenant: Tenant): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-05", version: "1.0.0" });
  registerListNotes(server, tenant);
  registerGetNote(server, tenant);
  registerCreateNote(server, notify, tenant);
  registerDeleteNote(server, notify, tenant);
  registerListCompanyMembers(server, tenant);
  registerNoteResource(server, tenant);
  registerSummarizeNotes(server);
  return server;
}
