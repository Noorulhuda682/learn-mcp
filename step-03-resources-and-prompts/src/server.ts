import { McpServer, type ServerNotifier } from "@modelcontextprotocol/server";
import { registerCreateNote } from "./tools/create-note";
import { registerDeleteNote } from "./tools/delete-note";
import { registerGetNote } from "./tools/get-note";
import { registerListNotes } from "./tools/list-notes";
import { registerNoteResource } from "./resources/note-resource";
import { registerSummarizeNotes } from "./prompts/summarize-notes";

// Builds a brand-new MCP server. createMcpHandler calls this for every request,
// so nothing one request registers or stores can reach another request.
// The notes themselves are in Workers KV (see src/notes/store.ts), not in this server.
// `notify` is the handler's own notifier. Tools use it to announce changes to the
// resource list; see index.ts for why it comes in as an argument.
export function createServer(notify: ServerNotifier): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-03", version: "1.0.0" });
  registerListNotes(server);
  registerGetNote(server);
  registerCreateNote(server, notify);
  registerDeleteNote(server, notify);
  registerNoteResource(server);
  registerSummarizeNotes(server);
  return server;
}
