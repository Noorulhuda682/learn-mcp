import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { NoteSummary } from "../notes/note";
import { listNotes } from "../notes/store";
import { storageFailure } from "./errors";
import type { Tenant } from "../tenant/tenant";

const ListNotesInput = z.object({
  limit: z
    .number({ error: "limit must be a whole number from 1 to 50. Leave it out to get 20." })
    .int("limit must be a whole number from 1 to 50.")
    .min(1, "limit must be at least 1.")
    .max(50, "limit must be 50 or fewer. Get the next page with nextCursor instead.")
    .default(20)
    .describe("How many notes to return in this page. Between 1 and 50; the default is 20."),
  cursor: z
    .string({ error: "cursor must be the nextCursor text from an earlier list_notes reply." })
    .min(1, "cursor must not be empty. Leave it out to start from the first page.")
    .max(512, "cursor is too long. Use the nextCursor text exactly as list_notes returned it.")
    .optional()
    .describe("The nextCursor from a previous list_notes reply, to get the next page. Leave it out for the first page."),
});

const ListNotesOutput = z.object({
  notes: z.array(NoteSummary).describe("Note summaries, oldest first. Each has an id, title and createdAt, but not the body."),
  count: z.number().int().describe("How many notes are in this page."),
  nextCursor: z.string().optional().describe("Pass this as cursor to get the next page. Absent when there are no more notes."),
});

// The tenant (company and user) comes from the verified token, never from the input.
// The store only reads and writes this user's keys.
export function registerListNotes(server: McpServer, tenant: Tenant): void {
  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description:
        "List saved notes, oldest first, showing each note's ID, title and creation time but not its body. Use this to see what notes exist, or to find a note's ID when you only know its title or topic. To read a note's full text, use get_note with the ID. Returns up to 50 notes per call; pass nextCursor as cursor to see more.",
      inputSchema: ListNotesInput,
      outputSchema: ListNotesOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ limit, cursor }) => {
      let page;
      try {
        page = await listNotes(tenant, limit, cursor);
      } catch (err) {
        return storageFailure(
          "list_notes",
          err,
          cursor
            ? "The cursor may be out of date. Call list_notes again without a cursor to start from the first page."
            : "Try again in a moment.",
          tenant.orgId,
        );
      }
      const text =
        page.notes.length === 0
          ? "No notes saved yet."
          : `Showing ${page.notes.length} note(s):\n` +
            page.notes.map((n) => `- ${n.id}: ${n.title} (${n.createdAt})`).join("\n") +
            (page.nextCursor ? "\nMore notes exist. Pass nextCursor as cursor to see them." : "");
      return {
        content: [{ type: "text", text }],
        structuredContent: { notes: page.notes, count: page.notes.length, nextCursor: page.nextCursor },
      };
    },
  );
}
