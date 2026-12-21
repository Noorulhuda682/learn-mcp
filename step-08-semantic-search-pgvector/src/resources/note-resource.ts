import {
  ProtocolError,
  ProtocolErrorCode,
  ResourceNotFoundError,
  ResourceTemplate,
  type McpServer,
} from "@modelcontextprotocol/server";
import { NoteId } from "../notes/note";
import type { Tenant } from "../tenant/tenant";
import { tenantKey } from "../tenant/keys";
import { DamagedNoteError, getNote, listNotes } from "../notes/store";

// The resource list is not paged in this step. The SDK calls the template's list
// callback without the request's cursor, so the list shows only the first page
// below, oldest first. Every note is still readable at its own note://{id} address, and
// list_notes pages through all of them.
const LIST_LIMIT = 50;

// The tenant scopes the resource to one user: a note:// address reads only that user's notes.
export function registerNoteResource(server: McpServer, tenant: Tenant): void {
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      // resources/list calls this. It returns summaries only, never note bodies,
      // so the list stays small enough for a model's context.
      list: async () => {
        const page = await listNotesOrFail(tenant);
        return {
          resources: page.notes.map((note) => ({
            uri: `note://${note.id}`,
            name: note.title,
            description: `Created ${note.createdAt}`,
            mimeType: "text/plain",
          })),
        };
      },
    }),
    {
      title: "Note",
      description: "One saved note, read as plain text: its title, a blank line, then its body.",
      mimeType: "text/plain",
    },
    async (uri, variables) => {
      // The URI is an address, not a permission check. Validate the ID the same way the
      // tools do, so a malformed address gets a clear -32602 error, not a store lookup.
      const parsed = NoteId.safeParse(String(variables.id));
      if (!parsed.success) {
        throw new ProtocolError(
          ProtocolErrorCode.InvalidParams,
          `The note address ${uri.href} is not valid. Use an address from resources/list, like note://note_<id>.`,
        );
      }

      let note;
      try {
        note = await getNote(tenant, parsed.data);
      } catch (err) {
        if (err instanceof DamagedNoteError) {
          // The note exists but cannot be read. This is a server fault, not a bad address.
          throw new ProtocolError(ProtocolErrorCode.InternalError, `${err.message} Other notes are not affected.`);
        }
        console.error(`${tenantKey(tenant)}: note resource read failed:`, err instanceof Error ? err.message : String(err));
        throw new ProtocolError(ProtocolErrorCode.InternalError, "The notes store did not respond. Try the read again.");
      }

      // A missing note is -32602 with the URI in the error data (the spec's MUST for
      // resources/read). Never return empty contents for it, because that is ambiguous.
      if (note === null) {
        throw new ResourceNotFoundError(uri.href);
      }

      return {
        contents: [{ uri: uri.href, mimeType: "text/plain", text: `${note.title}\n\n${note.body}` }],
      };
    },
  );
}

async function listNotesOrFail(tenant: Tenant) {
  try {
    return await listNotes(tenant, LIST_LIMIT);
  } catch (err) {
    console.error(`${tenantKey(tenant)}: note resource list failed:`, err instanceof Error ? err.message : String(err));
    throw new ProtocolError(ProtocolErrorCode.InternalError, "The notes store did not respond. Try the list again.");
  }
}
