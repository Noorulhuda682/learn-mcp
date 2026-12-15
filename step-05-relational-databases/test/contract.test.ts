import { describe, expect, it } from "vitest";
import { callTool, listTools, readReply } from "./helpers";

// Hosts read tool annotations to decide when to ask the user first, so each tool's
// hints must match what it really does. These tests check the hints the server sends.
describe("tool annotations", () => {
  it("marks the read tools readOnlyHint and delete_note destructiveHint", async () => {
    const body = (await (await listTools(1)).json()) as {
      result: { tools: { name: string; title?: string; annotations?: Record<string, boolean> }[] };
    };
    const byName = Object.fromEntries(body.result.tools.map((t) => [t.name, t]));

    expect(Object.keys(byName).sort()).toEqual(["create_note", "delete_note", "get_note", "list_company_members", "list_notes"]);

    for (const name of ["list_notes", "get_note"]) {
      expect(byName[name].annotations?.readOnlyHint).toBe(true);
      expect(byName[name].annotations?.destructiveHint).toBeUndefined();
      expect(byName[name].title).toBeTruthy();
    }

    expect(byName.delete_note.annotations?.destructiveHint).toBe(true);
    expect(byName.delete_note.annotations?.readOnlyHint).toBe(false);

    // create_note writes, but adds rather than removes, so it is not destructive.
    expect(byName.create_note.annotations?.readOnlyHint).toBe(false);
    expect(byName.create_note.annotations?.destructiveHint).toBe(false);
  });

  it("returns structured content with a text summary on every successful call", async () => {
    const created = await readReply(
      await callTool(10, "create_note", { title: "Contract", body: "Check the reply shape." }),
    );
    const note = created.result.structuredContent?.note as { id: string };
    expect(created.result.content[0].text).toContain(note.id);

    const list = await readReply(await callTool(11, "list_notes", {}));
    expect(list.result.structuredContent?.notes).toBeInstanceOf(Array);
    expect(list.result.content[0].text.length).toBeGreaterThan(0);

    const fetched = await readReply(await callTool(12, "get_note", { id: note.id }));
    expect(fetched.result.structuredContent?.note.body).toBe("Check the reply shape.");
    expect(fetched.result.content[0].text).toContain("Check the reply shape.");

    const deleted = await readReply(await callTool(13, "delete_note", { id: note.id }));
    expect(deleted.result.structuredContent).toEqual({ deleted: true, id: note.id });
    expect(deleted.result.content[0].text).toContain(note.id);
  });
});
