import { z } from "zod";

// A note ID looks like note_<13-digit milliseconds>_<8 hex characters>. The time part
// makes IDs sort by creation time, so KV's key order gives oldest-first lists.
export const NOTE_ID_PATTERN = /^note_\d{13}_[0-9a-f]{8}$/;

// Messages name the fix, because the model reads them and retries with the corrected input.
export const NoteId = z
  .string({ error: "id is required. Copy the note's ID exactly from list_notes or create_note." })
  .regex(NOTE_ID_PATTERN, "id must look like note_1765000000000_1a2b3c4d. Copy it exactly from list_notes or create_note.")
  .describe("The note's ID, as returned by create_note or list_notes.");

// The full note, as stored in KV and returned by get_note and create_note.
export const Note = z.object({
  id: NoteId,
  title: z.string().describe("The note's title."),
  body: z.string().describe("The note's full text."),
  createdAt: z.string().describe("When the note was created, as an ISO 8601 UTC string."),
});
export type Note = z.infer<typeof Note>;

// A note without its body, for lists. Lists stay small so they fit in the model's context.
export const NoteSummary = Note.omit({ body: true });
export type NoteSummary = z.infer<typeof NoteSummary>;
