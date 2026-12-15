import { describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { callToolAs, readReply, readResourceAs, signInNewUser, type ToolReply } from "./helpers";

// Each test signs users in through the real OAuth flow, so every call carries a token
// the server issued for that user and company.

function noteIdFrom(reply: ToolReply): string {
  return (reply.result.structuredContent?.note as { id: string }).id;
}

function listedIds(reply: ToolReply): string[] {
  return (reply.result.structuredContent?.notes as { id: string }[]).map((n) => n.id);
}

// Returns the text of a tool error. Fails the test if the call succeeded.
function errorText(reply: ToolReply): string {
  expect(reply.result.isError).toBe(true);
  return reply.result.content[0].text;
}

describe("notes are keyed by company and user", () => {
  it("stores each note under org:<orgId>:user:<userId>:note:<noteId>", async () => {
    const ada = await signInNewUser();
    const id = noteIdFrom(await readReply(await callToolAs(ada, 1, "create_note", { title: "Key", body: "check" })));

    const expected = `org:${ada.orgId}:user:${ada.userId}:note:${id}`;
    const stored = await env.NOTES.list({ prefix: `org:${ada.orgId}:user:${ada.userId}:note:` });
    expect(stored.keys.map((k) => k.name)).toContain(expected);
  });
});

describe("one user cannot see or change another user's notes", () => {
  it("hides a note from a user in a different company, in lists, reads, resources and deletes", async () => {
    const ada = await signInNewUser();
    const grace = await signInNewUser();
    const adasNote = noteIdFrom(
      await readReply(await callToolAs(ada, 2, "create_note", { title: "Ada private", body: "Only Ada's company." })),
    );

    // Grace's list does not contain Ada's note.
    const graceList = await readReply(await callToolAs(grace, 3, "list_notes", { limit: 50 }));
    expect(listedIds(graceList)).not.toContain(adasNote);

    // Grace cannot read it by ID, and the reply does not reveal that it exists.
    const graceGet = await readReply(await callToolAs(grace, 4, "get_note", { id: adasNote }));
    expect(errorText(graceGet)).toContain("No note has the ID");

    // Grace cannot read it through its note:// address either.
    const graceRead = await readResourceAs(grace, 5, `note://${adasNote}`);
    const readBody = (await graceRead.json()) as { error?: { code: number }; result?: unknown };
    // -32602 is the spec's "resource not found" code, the same one the resource tests expect.
    expect(readBody.error?.code).toBe(-32602);

    // Grace cannot delete it, and Ada still has it afterwards.
    const graceDelete = await readReply(await callToolAs(grace, 6, "delete_note", { id: adasNote }));
    expect(errorText(graceDelete)).toContain("nothing was deleted");
    const adaGet = await readReply(await callToolAs(ada, 7, "get_note", { id: adasNote }));
    expect(adaGet.result.isError).toBeUndefined();
  });

  it("keeps two members of the same company apart", async () => {
    const admin = await signInNewUser();
    const member = await signInNewUser({ joinCompany: admin.orgId });

    const adminNote = noteIdFrom(
      await readReply(await callToolAs(admin, 8, "create_note", { title: "Admin note", body: "Admin's own." })),
    );
    const memberNote = noteIdFrom(
      await readReply(await callToolAs(member, 9, "create_note", { title: "Member note", body: "Member's own." })),
    );

    // Each list shows only that user's notes, even though both are in one company.
    expect(listedIds(await readReply(await callToolAs(member, 10, "list_notes", { limit: 50 })))).toEqual([memberNote]);
    expect(listedIds(await readReply(await callToolAs(admin, 11, "list_notes", { limit: 50 })))).toEqual([adminNote]);

    // Neither can read or delete the other's note.
    expect(errorText(await readReply(await callToolAs(member, 12, "get_note", { id: adminNote })))).toContain(
      "No note has the ID",
    );
    expect(errorText(await readReply(await callToolAs(member, 13, "delete_note", { id: adminNote })))).toContain(
      "nothing was deleted",
    );
    expect((await readReply(await callToolAs(admin, 14, "get_note", { id: adminNote }))).result.isError).toBeUndefined();
  });
});

describe("list_company_members is for admins only", () => {
  it("lists everyone in the company for an admin", async () => {
    const admin = await signInNewUser();
    const member = await signInNewUser({ joinCompany: admin.orgId });

    const reply = await readReply(await callToolAs(admin, 15, "list_company_members", {}));
    expect(reply.result.isError).toBeUndefined();
    const members = reply.result.structuredContent?.members as { userId: string; role: string }[];
    const byId = Object.fromEntries(members.map((m) => [m.userId, m.role]));
    expect(byId[admin.userId]).toBe("admin");
    expect(byId[member.userId]).toBe("member");
    expect(reply.result.structuredContent?.count).toBe(2);
  });

  it("gives a member a clear 403-style error, and no member list", async () => {
    const admin = await signInNewUser();
    const member = await signInNewUser({ joinCompany: admin.orgId });

    const reply = await readReply(await callToolAs(member, 16, "list_company_members", {}));
    const text = errorText(reply);
    expect(text).toMatch(/^403 Forbidden/);
    expect(text).toContain("admins only");
    expect(reply.result.structuredContent).toBeUndefined();
    // The error names no one, so a member learns nothing about the company's people.
    expect(text).not.toContain(admin.email);
  });

  it("still lets a member use their own notes", async () => {
    const admin = await signInNewUser();
    const member = await signInNewUser({ joinCompany: admin.orgId });
    const reply = await readReply(await callToolAs(member, 18, "list_notes", { limit: 5 }));
    expect(reply.result.isError).toBeUndefined();
  });
});
