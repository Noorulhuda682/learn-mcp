import { describe, expect, it } from "vitest";
import { callTool, listTools, readReply } from "./helpers";

// Hosts read tool annotations to decide when to ask the user first, so each tool's
// hints must match what it really does. These tests check the hints the server sends.
describe("tool annotations", () => {
  it("marks read tools readOnlyHint and destructive write tools destructiveHint", async () => {
    const body = (await (await listTools(1)).json()) as {
      result: { tools: { name: string; title?: string; annotations?: Record<string, boolean> }[] };
    };
    const byName = Object.fromEntries(body.result.tools.map((t) => [t.name, t]));

    expect(Object.keys(byName).sort()).toEqual([
      "add_policy_document",
      "answer_business_question",
      "compare_designs",
      "create_note",
      "create_order",
      "delete_note",
      "describe_schema",
      "find_products",
      "get_company_settings",
      "get_note",
      "get_sales_summary",
      "invite_member",
      "list_company_members",
      "list_my_companies",
      "list_notes",
      "list_orders",
      "remove_member",
      "search_sales_policy",
      "update_company_playbook",
      "update_company_settings",
    ]);

    // Every read tool is read-only and closes over the company and its own data.
    for (const name of [
      "answer_business_question",
      "compare_designs",
      "describe_schema",
      "find_products",
      "get_company_settings",
      "get_note",
      "get_sales_summary",
      "list_company_members",
      "list_my_companies",
      "list_notes",
      "list_orders",
      "search_sales_policy",
    ]) {
      expect(byName[name].annotations?.readOnlyHint).toBe(true);
      expect(byName[name].annotations?.destructiveHint).toBeUndefined();
      expect(byName[name].annotations?.openWorldHint).toBe(false);
      expect(byName[name].title).toBeTruthy();
    }

    // Company administration writes are not read-only; removing a member is destructive.
    for (const name of ["invite_member", "update_company_playbook", "update_company_settings"]) {
      expect(byName[name].annotations?.readOnlyHint).toBe(false);
      expect(byName[name].annotations?.destructiveHint).toBe(false);
      expect(byName[name].annotations?.openWorldHint).toBe(false);
    }
    expect(byName.update_company_playbook.annotations?.idempotentHint).toBe(true);

    // add_policy_document writes as an admin. Replacing a document removes its
    // old passages (destructive), and sending the same document replaces it
    // with the same result (idempotent).
    expect(byName.add_policy_document.annotations?.readOnlyHint).toBe(false);
    expect(byName.add_policy_document.annotations?.destructiveHint).toBe(true);
    expect(byName.add_policy_document.annotations?.idempotentHint).toBe(true);
    expect(byName.add_policy_document.annotations?.openWorldHint).toBe(false);
    expect(byName.add_policy_document.title).toBeTruthy();
    expect(byName.remove_member.annotations?.readOnlyHint).toBe(false);
    expect(byName.remove_member.annotations?.destructiveHint).toBe(true);
    expect(byName.remove_member.annotations?.openWorldHint).toBe(false);

    // Both delete/remove-style and transactional write tools are flagged for hosts.
    expect(byName.delete_note.annotations?.destructiveHint).toBe(true);
    expect(byName.delete_note.annotations?.readOnlyHint).toBe(false);
    expect(byName.create_order.annotations?.destructiveHint).toBe(true);
    expect(byName.create_order.annotations?.readOnlyHint).toBe(false);
    expect(byName.create_order.annotations?.idempotentHint).toBe(false);
    expect(byName.create_order.annotations?.openWorldHint).toBe(false);

    // create_note writes, but adds rather than removes, so it is not destructive.
    expect(byName.create_note.annotations?.readOnlyHint).toBe(false);
    expect(byName.create_note.annotations?.destructiveHint).toBe(false);
    expect(byName.create_note.annotations?.openWorldHint).toBe(false);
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
