import type { McpServer, ServerNotifier } from "@modelcontextprotocol/server";
import { z } from "zod";
import { Note } from "../notes/note";
import { createNewNote } from "../notes/store";
import { storageFailure } from "./errors";
import type { Tenant } from "../tenant/tenant";

const CreateNoteInput = z.object({
  title: z
    .string({ error: "title is required: a short name for the note." })
    .trim()
    .min(1, "title must not be empty. Give the note a short name.")
    .max(120, "title is too long (120 characters at most). Shorten it and try again.")
    .describe("A short title for the note, for example 'Karachi Foods price list request'."),
  body: z
    .string({ error: "body is required: the note's text." })
    .trim()
    .min(1, "body must not be empty. Write the note's text.")
    .max(2000, "body is too long (2000 characters at most). Save two shorter notes instead.")
    .describe("The note's full text. Keep the facts the user gave you, and do not add new ones."),
});

const CreateNoteOutput = z.object({
  note: Note.describe("The note that was saved, with its new ID."),
});

// The tenant (company and user) comes from the verified token, never from the input.
// The store only reads and writes this user's keys.
export function registerCreateNote(server: McpServer, notify: ServerNotifier, tenant: Tenant): void {
  server.registerTool(
    "create_note",
    {
      title: "Create a note",
      description:
        "Save a new note with a title and body, and return it with its new ID. Use this when the user asks you to remember, note or record something. It does not change or delete any existing note. Each call saves a new note, so use list_notes first if the note may already exist.",
      inputSchema: CreateNoteInput,
      outputSchema: CreateNoteOutput,
      // Creating adds data but does not overwrite or remove any, so it is not destructive.
      // It is not idempotent: calling it twice saves two notes.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ title, body }) => {
      let note;
      try {
        note = await createNewNote(tenant, title, body);
      } catch (err) {
        // The write may have gone through before the failure, so the model should check before retrying.
        return storageFailure(
          "create_note",
          err,
          "The note may or may not have been saved. Call list_notes to check before you create it again.",
          tenant.orgId,
        );
      }
      // Tell open subscriptions/listen streams that the resource list changed. Sent only
      // after the write succeeds, so a client never re-lists before the note exists.
      notify.resourcesChanged();
      return {
        content: [{ type: "text", text: `Created note ${note.id}: "${note.title}".` }],
        structuredContent: { note },
      };
    },
  );
}
