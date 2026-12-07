import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";

// A prompt is a message template the user picks, often from a slash menu. This one
// builds a single message and does nothing else: no note is read or changed here.
// The model does the reading, through the notes tools and resources, after the user sends it.
//
// Notes have no tags yet, so `tag` is a plain text match: the model looks for the
// word or phrase in each note's title and body. A real tag field would be a data change.
const SummarizeNotesArgs = z.object({
  tag: z
    .string({ error: "tag must be text: a word or short phrase to look for." })
    .trim()
    .min(1, "tag must not be empty. Leave it out to summarize every note.")
    .max(60, "tag is too long (60 characters at most).")
    .regex(/^[^\r\n]+$/, "tag must be on one line.")
    .optional()
    .describe("Optional. A word or phrase to look for in note titles and bodies. Leave it out to summarize all notes."),
});

// Notes are summarized in a bounded batch, so the reply fits in the model's context.
const MAX_NOTES = 20;

export function registerSummarizeNotes(server: McpServer): void {
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize my notes",
      description: "Summarize the saved notes, or only the notes that mention a word or phrase.",
      argsSchema: SummarizeNotesArgs,
    },
    ({ tag }) => {
      const scope = tag
        ? `Summarize the saved notes that mention "${tag}" in the title or body.`
        : "Summarize all of the saved notes.";

      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                scope,
                "",
                "How to do it:",
                `1. Call list_notes to get the notes. If it returns a nextCursor, call it again with that cursor until there is none, but stop after 5 pages.`,
                `2. Read the full text of up to ${MAX_NOTES} notes with get_note, or with each note's note://<id> resource, starting with the most recent. list_notes returns the oldest first, so take the notes from the end of the list. Skip a note if you cannot read it, and say so.`,
                tag
                  ? `3. Keep only the notes whose title or body contains "${tag}" (ignore capital letters). Say how many notes matched.`
                  : "3. Use every note you could read.",
                "4. Write a short summary: one line per note, with the note's title in bold, then the points that matter. Group notes that cover the same topic.",
                `5. If there were more than ${MAX_NOTES} notes, say how many you left out.`,
                "",
                "Use only what the notes say. Do not add facts, and do not create, change or delete any note.",
              ].join("\n"),
            },
          },
        ],
      };
    },
  );
}
