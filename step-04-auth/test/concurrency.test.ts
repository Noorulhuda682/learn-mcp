import { describe, expect, it } from "vitest";
import { callTool, listTools, readReply } from "./helpers";

describe("notes under concurrent requests", () => {
  it("saves each caller's own note when 20 creates run at the same time", async () => {
    // 20 different titles, so a reply that mixes up two requests shows up as a wrong title.
    const titles = Array.from({ length: 20 }, (_, i) => `Note ${String(i).padStart(2, "0")}`);

    // Start all 20 requests before awaiting any of them, so they overlap in the Worker.
    const responses = await Promise.all(
      titles.map((title, i) => callTool(i + 1, "create_note", { title, body: `Body for ${title}` })),
    );

    for (let i = 0; i < titles.length; i++) {
      const reply = await readReply(responses[i]);
      expect(reply.id).toBe(i + 1);
      expect(reply.result.isError).toBeFalsy();
      expect(reply.result.structuredContent?.note.title).toBe(titles[i]);
    }

    // All 20 notes should now be listed, each one saved exactly once.
    const list = await readReply(await callTool(100, "list_notes", { limit: 50 }));
    const listed = (list.result.structuredContent?.notes as { title: string }[]).map((n) => n.title);
    for (const title of titles) {
      expect(listed.filter((t) => t === title)).toHaveLength(1);
    }
  });

  it("creates, reads, deletes and reports missing notes as recoverable errors", async () => {
    const created = await readReply(
      await callTool(200, "create_note", { title: "Price list", body: "Send it on Friday." }),
    );
    const note = created.result.structuredContent?.note as { id: string; title: string; body: string };
    expect(note.title).toBe("Price list");
    expect(note.id).toMatch(/^note_\d{13}_[0-9a-f]{8}$/);

    const fetched = await readReply(await callTool(201, "get_note", { id: note.id }));
    expect(fetched.result.structuredContent?.note.body).toBe("Send it on Friday.");

    const deleted = await readReply(await callTool(202, "delete_note", { id: note.id }));
    expect(deleted.result.isError).toBeFalsy();
    expect(deleted.result.structuredContent?.deleted).toBe(true);

    // After the delete, both get and a second delete return an error the model can act on.
    const missing = await readReply(await callTool(203, "get_note", { id: note.id }));
    expect(missing.result.isError).toBe(true);
    expect(missing.result.content[0].text).toContain("list_notes");

    const again = await readReply(await callTool(204, "delete_note", { id: note.id }));
    expect(again.result.isError).toBe(true);
  });
});
