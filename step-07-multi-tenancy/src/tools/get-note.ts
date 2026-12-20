import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { Note, NoteId } from "../notes/note";
import { getNote } from "../notes/store";
import { storageFailure, toolError } from "./errors";
import type { Tenant } from "../tenant/tenant";

const GetNoteInput = z.object({
  id: NoteId,
});

const GetNoteOutput = z.object({
  note: Note.describe("The full note, with its title and body."),
});

// The tenant (company and user) comes from the verified token, never from the input.
// The store only reads and writes this user's keys.
export function registerGetNote(server: McpServer, tenant: Tenant): void {
  server.registerTool(
    "get_note",
    {
      title: "Get a note",
      description:
        "Return one note's full title and body, given its ID. Use this when you already have the ID, from list_notes or create_note, and need the note's text. If you only have the title or topic, use list_notes first to find the ID. Returns an error if no note has that ID.",
      inputSchema: GetNoteInput,
      outputSchema: GetNoteOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      let note;
      try {
        note = await getNote(tenant, id);
      } catch (err) {
        return storageFailure("get_note", err, "Try the same ID again in a moment.", tenant.orgId);
      }
      // A missing note is a recoverable error. The hint tells the model where to look next.
      if (note === null) {
        return toolError(`No note has the ID "${id}". Use list_notes to find the right ID.`);
      }
      return {
        content: [{ type: "text", text: `${note.title}\n\n${note.body}` }],
        structuredContent: { note },
      };
    },
  );
}
