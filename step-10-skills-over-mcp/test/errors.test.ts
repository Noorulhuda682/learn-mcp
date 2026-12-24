import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { storageFailure } from "../src/tools/errors";
import { callTool, currentUser, readReply, type ToolReply } from "./helpers";
import { noteKey } from "../src/tenant/keys";

// Every failure below must come back as a normal reply with isError set and a message the
// model can act on. None may arrive as an HTTP error or a thrown exception.
function expectRecoverable(reply: ToolReply): string {
  expect(reply.result.isError).toBe(true);
  return reply.result.content[0].text;
}

describe("invalid input", () => {
  it("names the missing field and what to send instead", async () => {
    const reply = await readReply(await callTool(1, "create_note", { title: "t" }));
    expect(expectRecoverable(reply)).toContain("body is required");
  });

  it("says where a valid ID comes from", async () => {
    const reply = await readReply(await callTool(2, "get_note", { id: "nope" }));
    const text = expectRecoverable(reply);
    expect(text).toContain("note_");
    expect(text).toContain("list_notes");
  });

  it("explains the limit range and how to get more notes", async () => {
    const reply = await readReply(await callTool(3, "list_notes", { limit: 500 }));
    expect(expectRecoverable(reply)).toContain("50 or fewer");
  });

  it("rejects an empty title after trimming", async () => {
    const reply = await readReply(await callTool(4, "create_note", { title: "   ", body: "x" }));
    expect(expectRecoverable(reply)).toContain("title must not be empty");
  });
});

describe("missing and damaged notes", () => {
  it("reports a missing note and points to list_notes", async () => {
    const reply = await readReply(await callTool(10, "get_note", { id: "note_1765000000000_deadbeef" }));
    const text = expectRecoverable(reply);
    expect(text).toContain("No note has the ID");
    expect(text).toContain("list_notes");
  });

  it("does not report a damaged note as missing, and keeps the other notes listable", async () => {
    const badId = "note_1765000000001_baddbad0";
    const user = await currentUser();
    // kv_namespaces is present in wrangler.jsonc; write invalid JSON to KV.
    const user2 = await currentUser();
    await env.learn_mcp_step_10_notes.put(
      noteKey({ userId: user2.userId, orgId: user2.orgId, role: "admin", tier: "shared" }, badId),
      "{not json",
    );
    const goodCreated = await readReply(
      await callTool(11, "create_note", { title: "Still fine", body: "Other notes keep working." }),
    );
    const goodId = (goodCreated.result.structuredContent?.note as { id: string }).id;

    const fetched = await readReply(await callTool(12, "get_note", { id: badId }));
    const text = expectRecoverable(fetched);
    expect(text).toContain("damaged");
    expect(text).not.toContain("No note has the ID");

    const list = await readReply(await callTool(13, "list_notes", { limit: 50 }));
    const ids = (list.result.structuredContent?.notes as { id: string }[]).map((n) => n.id);
    expect(ids).toContain(goodId);
    expect(ids).not.toContain(badId);

    // A damaged note can still be removed, so the user is not stuck with it.
    const deleted = await readReply(await callTool(14, "delete_note", { id: badId }));
    expect(deleted.result.isError).toBeFalsy();
  });
});

describe("storage failures", () => {
  it("never shows the internal error to the model", () => {
    const reply = storageFailure("get_note", new Error("KV: secret-internal-detail"), "Try again in a moment.");
    expect(reply.isError).toBe(true);
    expect(reply.content[0].text).not.toContain("secret-internal-detail");
    expect(reply.content[0].text).toContain("Try again in a moment.");
  });
});
