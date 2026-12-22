import { describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { createTenantRouter } from "../../src/tenant/router";
import { createTestEmbedder, TEST_EMBEDDING_MODEL } from "../../src/embeddings/embed";
import {
  MAX_POLICY_DOCUMENT_CHARS,
  MAX_POLICY_RULE_CHARS,
  addPolicyDocument,
} from "../../src/policies/documents";
import { AdminRequiredError } from "../../src/tenant/tenant";
import {
  callToolAs,
  readReply,
  signInNewUser,
  type TestUser,
  type ToolReply,
} from "../helpers";
import { tenantOf } from "../tenancy/fixtures";

const db = createTenantRouter(env);

function errorReply(reply: ToolReply): string {
  expect(reply.result.isError).toBe(true);
  return reply.result.content[0].text;
}

type StoredDocument = {
  documentId: string;
  title: string;
  passages: { line: number; content: string; dimensions: number }[];
};

// Reads a company's stored policy documents and passages inside its tenant
// transaction, so the test sees exactly what forced RLS lets that company see.
async function storedPolicyContent(user: TestUser): Promise<StoredDocument[]> {
  return db.withTenant(tenantOf(user), async (client) => {
    const docs = await client.query<{ document_id: string; title: string }>(
      `SELECT document_id, title
         FROM public.policy_documents
        ORDER BY document_id`,
    );
    const passages = await client.query<{
      document_id: string;
      line: number;
      content: string;
      dimensions: number;
    }>(
      `SELECT document_id, line, content, vector_dims(embedding)::int AS dimensions
         FROM public.policy_passages
        ORDER BY document_id, line`,
    );
    return docs.rows.map((doc) => ({
      documentId: doc.document_id,
      title: doc.title,
      passages: passages.rows
        .filter((row) => row.document_id === doc.document_id)
        .map((row) => ({
          line: row.line,
          content: row.content,
          dimensions: row.dimensions,
        })),
    }));
  });
}

async function addDocument(
  user: TestUser,
  id: number,
  input: { documentId: string; title: string; content: string },
): Promise<ToolReply> {
  return readReply(await callToolAs(user, id, "add_policy_document", input));
}

const DISCOUNT_DOCUMENT = {
  documentId: "discounts.md",
  title: "Discount policy",
  content: [
    "1. Standard discount: account managers may give at most 10% off list price to a new customer.",
    "2. Volume discount: orders of 500 units or more may receive up to 15% off with manager approval.",
    "3. Discount approval: any discount above 10% must be approved in writing by the finance director.",
  ].join("\n"),
};

describe("add_policy_document authorization", () => {
  it("refuses a member and a demoted admin without changing any rows", async () => {
    const admin = await signInNewUser();
    const member = await signInNewUser({ joinCompany: admin.orgId });

    const memberReply = await addDocument(member, 1, DISCOUNT_DOCUMENT);
    expect(errorReply(memberReply)).toMatch(/^403 Forbidden/);
    expect(errorReply(memberReply)).toMatch(/admins only/);
    expect(await storedPolicyContent(admin)).toEqual([]);

    // Demote a second admin in D1. The next request resolves the role fresh from
    // the membership table, so the old admin token can no longer write policies.
    const demotedAdmin = await signInNewUser();
    await env.AUTH_DB!.prepare(
      'UPDATE "member" SET "role" = ? WHERE "organizationId" = ? AND "userId" = ?',
    )
      .bind("member", demotedAdmin.orgId, demotedAdmin.userId)
      .run();

    const demotedReply = await addDocument(demotedAdmin, 2, DISCOUNT_DOCUMENT);
    expect(errorReply(demotedReply)).toMatch(/^403 Forbidden/);
    expect(await storedPolicyContent(demotedAdmin)).toEqual([]);
  });

  it("re-checks the database role right before writing, even with a stale tenant claim", async () => {
    const admin = await signInNewUser();
    // A token/tenant object captured while the user was still an admin.
    const staleTenant = { ...tenantOf(admin), role: "admin" as const };
    await env.AUTH_DB!.prepare(
      'UPDATE "member" SET "role" = ? WHERE "organizationId" = ? AND "userId" = ?',
    )
      .bind("member", admin.orgId, admin.userId)
      .run();

    await expect(
      addPolicyDocument({
        authDb: env.AUTH_DB,
        db,
        tenant: staleTenant,
        embedder: createTestEmbedder(),
        input: DISCOUNT_DOCUMENT,
      }),
    ).rejects.toThrow(AdminRequiredError);
    expect(await storedPolicyContent(admin)).toEqual([]);
  });
});

describe("add_policy_document validation", () => {
  it("rejects oversized documents, overlong rules, too many rules and bad formatting without writing", async () => {
    const admin = await signInNewUser();

    // The Zod schema stops a document beyond the character limit.
    const oversized = await addDocument(admin, 1, {
      documentId: "discounts.md",
      title: "Discount policy",
      content: `1. ${"a".repeat(MAX_POLICY_DOCUMENT_CHARS)}`,
    });
    const oversizedText = errorReply(oversized);
    expect(oversizedText).toContain("too large");
    expect(oversizedText).toContain(MAX_POLICY_DOCUMENT_CHARS.toLocaleString("en-US"));

    // A rule that is too long passes the schema, then the split check rejects it.
    const overlongRule = await addDocument(admin, 2, {
      documentId: "discounts.md",
      title: "Discount policy",
      content: `1. ${"a".repeat(MAX_POLICY_RULE_CHARS + 1)}`,
    });
    const overlongText = errorReply(overlongRule);
    expect(overlongText).toContain(`Rule 1 is ${MAX_POLICY_RULE_CHARS + 1} characters`);
    expect(overlongText).toContain("Nothing was written");

    // More than 100 numbered rules is refused as well.
    const tooManyRules = await addDocument(admin, 3, {
      documentId: "discounts.md",
      title: "Discount policy",
      content: Array.from({ length: 101 }, (_, index) => `${index + 1}. Rule ${index + 1}`).join("\n"),
    });
    expect(errorReply(tooManyRules)).toContain("has 101 rules; the limit is 100");

    // Unnumbered lines are not valid policy content.
    const malformed = await addDocument(admin, 4, {
      documentId: "discounts.md",
      title: "Discount policy",
      content: "Standard discount: 10% off list price.",
    });
    const malformedText = errorReply(malformed);
    expect(malformedText).toMatch(/not valid/i);
    expect(malformedText).toMatch(/numbered rule per line/i);
    expect(malformedText).toContain("Nothing was written");

    // A document ID with uppercase letters or spaces is refused by the schema.
    const badId = await addDocument(admin, 5, {
      ...DISCOUNT_DOCUMENT,
      documentId: "Discounts Policy.md",
    });
    expect(errorReply(badId)).toMatch(/documentId must use lowercase/);

    expect(await storedPolicyContent(admin)).toEqual([]);
  });
});

describe("add_policy_document creation and atomic replacement", () => {
  it("creates a document, then atomically replaces it with no stale lines left behind", async () => {
    const admin = await signInNewUser();

    const created = await addDocument(admin, 1, DISCOUNT_DOCUMENT);
    expect(created.result.isError).toBeUndefined();
    expect(created.result.structuredContent).toEqual({
      documentId: "discounts.md",
      title: "Discount policy",
      replaced: false,
      ruleCount: 3,
      lines: [1, 2, 3],
      model: TEST_EMBEDDING_MODEL,
    });
    expect(created.result.content[0]!.text).toContain("Added");
    expect(created.result.content[0]!.text).toContain("lines 1-3");

    let stored = await storedPolicyContent(admin);
    expect(stored).toHaveLength(1);
    expect(stored[0]!.title).toBe("Discount policy");
    expect(stored[0]!.passages.map((passage) => passage.line)).toEqual([1, 2, 3]);
    expect(stored[0]!.passages.every((passage) => passage.dimensions === 1024)).toBe(true);
    expect(stored[0]!.passages[0]!.content).toContain("at most 10% off list price");

    // Replace the same documentId with a shorter, newer version. The old line 3
    // must disappear, not linger next to the new rules.
    const replacement = {
      documentId: "discounts.md",
      title: "Discount policy (2027)",
      content: [
        "1. Standard discount: account managers may give at most 12% off list price to a new customer.",
        "2. Discount approval: any discount above 12% must be approved in writing by the finance director.",
      ].join("\n"),
    };
    const replaced = await addDocument(admin, 2, replacement);
    expect(replaced.result.isError).toBeUndefined();
    expect(replaced.result.structuredContent).toEqual({
      documentId: "discounts.md",
      title: "Discount policy (2027)",
      replaced: true,
      ruleCount: 2,
      lines: [1, 2],
      model: TEST_EMBEDDING_MODEL,
    });
    expect(replaced.result.content[0]!.text).toContain("Replaced");
    expect(replaced.result.content[0]!.text).toContain("lines 1-2");

    stored = await storedPolicyContent(admin);
    expect(stored).toHaveLength(1);
    expect(stored[0]!.title).toBe("Discount policy (2027)");
    expect(stored[0]!.passages.map((passage) => passage.line)).toEqual([1, 2]);
    expect(stored[0]!.passages[0]!.content).toContain("at most 12% off list price");
    expect(stored[0]!.passages.map((passage) => passage.content).join("\n")).not.toContain(
      "Volume discount",
    );
    expect(stored[0]!.passages.map((passage) => passage.content).join("\n")).not.toContain("15%");

    // A failed replacement is rejected before the transaction opens, so the
    // previous version stays intact and searchable.
    const failed = await addDocument(admin, 3, {
      documentId: "discounts.md",
      title: "Broken version",
      content: "not a numbered rule",
    });
    expect(errorReply(failed)).toContain("Nothing was written");
    stored = await storedPolicyContent(admin);
    expect(stored).toHaveLength(1);
    expect(stored[0]!.title).toBe("Discount policy (2027)");
    expect(stored[0]!.passages.map((passage) => passage.line)).toEqual([1, 2]);
    expect(stored[0]!.passages[0]!.content).toContain("at most 12% off list price");

    // The replaced passage is immediately searchable with citations.
    const search = await readReply(
      await callToolAs(admin, 4, "search_sales_policy", {
        query: "What is the standard discount for a new customer?",
      }),
    );
    const matches = search.result.structuredContent?.matches as {
      documentId: string;
      line: number;
      content: string;
    }[];
    expect(matches[0]!.documentId).toBe("discounts.md");
    expect(matches[0]!.line).toBe(1);
    expect(matches[0]!.content).toContain("at most 12% off list price");
  });

  it("replaces a document only for the signed-in company and leaves another company's document alone", async () => {
    const acme = await signInNewUser();
    const globex = await signInNewUser();

    const acmeAdded = await addDocument(acme, 1, {
      documentId: "discounts.md",
      title: "Acme policy",
      content: "1. Acme rule one: standard discount is 10%.\n2. Acme rule two: approval above 10%.",
    });
    expect(acmeAdded.result.structuredContent?.replaced).toBe(false);
    const globexAdded = await addDocument(globex, 2, {
      documentId: "discounts.md",
      title: "Globex policy",
      content:
        "1. Globex rule one: standard discount is 15%.\n2. Globex rule two: approval above 15%.\n3. Globex rule three: volume orders need review.",
    });
    expect(globexAdded.result.structuredContent?.replaced).toBe(false);

    // Replace Acme's discounts.md with one new rule.
    const acmeReplaced = await addDocument(acme, 3, {
      documentId: "discounts.md",
      title: "Acme policy v2",
      content: "1. Acme updated rule: standard discount is 8%.",
    });
    expect(acmeReplaced.result.structuredContent?.replaced).toBe(true);
    expect(acmeReplaced.result.structuredContent?.ruleCount).toBe(1);

    const acmeStored = await storedPolicyContent(acme);
    expect(acmeStored).toHaveLength(1);
    expect(acmeStored[0]!.title).toBe("Acme policy v2");
    expect(acmeStored[0]!.passages.map((passage) => passage.line)).toEqual([1]);
    expect(acmeStored[0]!.passages[0]!.content).toBe(
      "Acme updated rule: standard discount is 8%.",
    );
    expect(JSON.stringify(acmeStored)).not.toContain("Globex");

    // Globex's document with the same documentId is completely untouched.
    const globexStored = await storedPolicyContent(globex);
    expect(globexStored).toHaveLength(1);
    expect(globexStored[0]!.title).toBe("Globex policy");
    expect(globexStored[0]!.passages.map((passage) => passage.line)).toEqual([1, 2, 3]);
    expect(globexStored[0]!.passages[0]!.content).toContain("15%");
    expect(globexStored[0]!.passages[2]!.content).toContain("volume orders need review");
    expect(JSON.stringify(globexStored)).not.toContain("Acme");

    // Each company's search cites only its own rule.
    const acmeSearch = await readReply(
      await callToolAs(acme, 4, "search_sales_policy", {
        query: "What is the standard discount for a new customer?",
      }),
    );
    const acmeMatches = acmeSearch.result.structuredContent?.matches as { content: string }[];
    expect(acmeMatches[0]!.content).toContain("8%");
    expect(JSON.stringify(acmeSearch.result)).not.toContain("15%");

    const globexSearch = await readReply(
      await callToolAs(globex, 5, "search_sales_policy", {
        query: "What is the standard discount for a new customer?",
      }),
    );
    const globexMatches = globexSearch.result.structuredContent?.matches as { content: string }[];
    expect(globexMatches[0]!.content).toContain("15%");
    expect(JSON.stringify(globexSearch.result)).not.toContain("8%");
  });
});
