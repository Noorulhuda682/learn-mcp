import type { McpServer, ServerNotifier } from "@modelcontextprotocol/server";
import { z } from "zod";
import { NoteId } from "../notes/note";
import { deleteNote } from "../notes/store";
import { storageFailure, toolError } from "./errors";
import type { Tenant } from "../tenant/tenant";

const DeleteNoteInput = z.object({
  id: NoteId,
});

const DeleteNoteOutput = z.object({
  deleted: z.literal(true).describe("Always true in a successful reply."),
  id: NoteId.describe("The ID of the note that was deleted."),
});

// The tenant (company and user) comes from the verified token, never from the input.
// The store only reads and writes this user's keys.
export function registerDeleteNote(server: McpServer, notify: ServerNotifier, tenant: Tenant): void {
  server.registerTool(
    "delete_note",
    {
      title: "Delete a note",
      description:
        "Permanently delete one note, given its ID. Use this only when the user has asked to delete or remove a specific note. It cannot be undone. If you do not have the ID, use list_notes to find it, and use get_note to check the note is the one the user means.",
      inputSchema: DeleteNoteInput,
      outputSchema: DeleteNoteOutput,
      // Marked destructive so the host can ask the user before it runs. A second delete of
      // the same ID finds nothing and changes nothing, so it is idempotent.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      let deleted;
      try {
        deleted = await deleteNote(tenant, id);
      } catch (err) {
        return storageFailure(
          "delete_note",
          err,
          "The note may or may not have been deleted. Call list_notes to check before you try again.",
          tenant.orgId,
        );
      }
      if (!deleted) {
        return toolError(`No note has the ID "${id}", so nothing was deleted. Use list_notes to find the right ID.`);
      }
      // Only a real deletion changes the list, so a repeated delete sends nothing.
      notify.resourcesChanged();
      return {
        content: [{ type: "text", text: `Deleted note ${id}.` }],
        structuredContent: { deleted: true as const, id },
      };
    },
  );
}
