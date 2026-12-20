import { describe, expect, it } from "vitest";
import { callTool, listResources, readResource, readReply } from "./helpers";

type RpcReply = {
  id: number;
  result?: any;
  error?: { code: number; message: string; data?: Record<string, unknown> };
};

async function rpc(response: Response): Promise<RpcReply> {
  if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
  return (await response.json()) as RpcReply;
}

async function createNote(id: number, title: string, body: string): Promise<{ id: string; title: string }> {
  const reply = await readReply(await callTool(id, "create_note", { title, body }));
  return reply.result.structuredContent?.note as { id: string; title: string };
}

// Each note is published as note://{id}. The list shows the note's title, and reading
// the address returns the same text that get_note returns.
describe("notes as resources", () => {
  it("lists each note as a note:// resource with its title", async () => {
    const note = await createNote(100, "Resource list", "Listed by its address.");

    const reply = await rpc(await listResources(101));
    const entry = reply.result.resources.find((r: { uri: string }) => r.uri === `note://${note.id}`);
    expect(entry).toBeDefined();
    expect(entry.name).toBe("Resource list");
    expect(entry.mimeType).toBe("text/plain");
    // The list carries summaries only, never the note body.
    expect(entry.text).toBeUndefined();
  });

  it("reads a note's text from its address, the same text get_note returns", async () => {
    const note = await createNote(102, "Read me", "The body of the note.");

    const reply = await rpc(await readResource(103, `note://${note.id}`));
    expect(reply.error).toBeUndefined();
    expect(reply.result.contents[0].uri).toBe(`note://${note.id}`);
    expect(reply.result.contents[0].mimeType).toBe("text/plain");
    expect(reply.result.contents[0].text).toBe("Read me\n\nThe body of the note.");
  });

  it("returns -32602 with the URI for an address with no note, never empty contents", async () => {
    const missing = "note://note_0000000000000_00000000";
    const reply = await rpc(await readResource(104, missing));
    expect(reply.result).toBeUndefined();
    expect(reply.error?.code).toBe(-32602);
    expect(reply.error?.data?.uri).toBe(missing);
  });

  it("returns -32602 for a malformed address before it reaches the store", async () => {
    const reply = await rpc(await readResource(105, "note://not-a-note-id"));
    expect(reply.result).toBeUndefined();
    expect(reply.error?.code).toBe(-32602);
  });

  it("drops a deleted note from the list and makes its address unreadable", async () => {
    const note = await createNote(106, "Going away", "Deleted in this test.");
    await callTool(107, "delete_note", { id: note.id });

    const list = await rpc(await listResources(108));
    expect(list.result.resources.some((r: { uri: string }) => r.uri === `note://${note.id}`)).toBe(false);

    const read = await rpc(await readResource(109, `note://${note.id}`));
    expect(read.error?.code).toBe(-32602);
  });
});
