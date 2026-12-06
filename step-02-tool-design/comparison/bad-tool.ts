import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createNewNote, deleteNote, getNote, listNotes } from "../src/notes/store";

// DELIBERATELY BAD. Do not register this in src/server.ts. It exists only so the
// comparison in COMPARISON.md can point at real code. Every choice below is a mistake on purpose.
export function registerBadNotesTool(server: McpServer): void {
  server.registerTool(
    // A vague name: "notes" says nothing about whether it lists, reads, writes or deletes.
    "notes",
    // No title, no description, no annotations, no outputSchema.
    {
      // A loose schema: any action string is accepted, and data can be anything.
      // `any` is used on purpose here, to show what a loose schema costs the model.
      inputSchema: z.object({ action: z.string(), data: z.any() }),
    },
    async ({ action, data }) => {
      // Reads and writes share one tool, so the host cannot tell them apart.
      if (action === "list") {
        // No limit check: data.n = 500 is passed straight through.
        const page = await listNotes(data?.n ?? 20);
        return { content: [{ type: "text", text: JSON.stringify(page) }] };
      }
      if (action === "get") {
        // A missing note returns the text "null", not an error.
        const note = await getNote(data);
        return { content: [{ type: "text", text: JSON.stringify(note) }] };
      }
      if (action === "create") {
        // Returns "ok" with no ID, so the model has nothing to use in a follow-up call.
        await createNewNote(data.t, data.b);
        return { content: [{ type: "text", text: "ok" }] };
      }
      if (action === "delete") {
        // Says "ok" even when nothing was deleted, so the model believes the delete worked.
        await deleteNote(data);
        return { content: [{ type: "text", text: "ok" }] };
      }
      // An unknown action throws, so the model sees a crash, not a list of valid actions.
      throw new Error("bad action");
    },
  );
}
