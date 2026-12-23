import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { AdminRequiredError, type Tenant } from "../tenant/tenant";
import type { TenantDatabase } from "../tenant/router";
import {
  createEmbedder,
  EmbeddingError,
  assertSameEmbeddingModel,
  expectedEmbeddingModel,
  type EmbeddingEnv,
} from "../embeddings/embed";
import {
  MAX_POLICY_DOCUMENT_CHARS,
  MAX_POLICY_DOCUMENT_ID_CHARS,
  MAX_POLICY_TITLE_CHARS,
  POLICY_DOCUMENT_ID_PATTERN,
  PolicyDocumentError,
  addPolicyDocument,
} from "../policies/documents";
import { databaseFailure, toolError } from "./errors";

// The env the add_policy_document tool reads: the active embedder's provider
// switch and AI binding, plus the auth database used to re-check the role.
export type PolicyToolEnv = EmbeddingEnv & { AUTH_DB?: D1Database };

// Input for add_policy_document. The company comes only from the verified
// tenant, so there is no company field. Limits are part of the schema; the
// policy module enforces the same limits with friendly messages for rule count
// and per-rule length after the numbered rules are split.
const AddPolicyDocumentInput = z.object({
  documentId: z
    .string()
    .trim()
    .min(1, "documentId is required, for example discounts.md.")
    .max(
      MAX_POLICY_DOCUMENT_ID_CHARS,
      `documentId must be ${MAX_POLICY_DOCUMENT_ID_CHARS} characters or fewer.`,
    )
    .regex(
      POLICY_DOCUMENT_ID_PATTERN,
      "documentId must use lowercase letters, numbers, dots, dashes or underscores, start with a letter or number, and look like discounts.md.",
    )
    .describe(
      'Stable ID for the document, for example "discounts.md". Sending an existing ID replaces that document for this company.',
    ),
  title: z
    .string()
    .trim()
    .min(1, "title is required, for example Discount policy.")
    .max(MAX_POLICY_TITLE_CHARS, `title must be ${MAX_POLICY_TITLE_CHARS} characters or fewer.`)
    .describe('Human-readable title used in citations, for example "Discount policy".'),
  content: z
    .string()
    .trim()
    .min(1, 'content is required: one numbered rule per line, for example "1. ...".')
    .max(
      MAX_POLICY_DOCUMENT_CHARS,
      `Policy document is too large: keep it to ${MAX_POLICY_DOCUMENT_CHARS.toLocaleString("en-US")} characters or fewer, or split it into separate documents.`,
    )
    .describe(
      "The whole document as numbered rules, one per line, for example \"1. Standard discount: ...\\n2. ...\". Blank lines are ignored; every other line must start with a number such as 1. or 1).",
    ),
});

const AddPolicyDocumentOutput = z.object({
  documentId: z.string().describe("The document ID that was written."),
  title: z.string().describe("The document title that was stored."),
  replaced: z
    .boolean()
    .describe("True when an earlier version of this document ID was replaced; false when it was created."),
  ruleCount: z.number().int().describe("How many rules (passages) the document now has."),
  lines: z
    .array(z.number().int())
    .describe("The 1-based line numbers stored, one per rule; these are the lines search_sales_policy cites."),
  model: z.string().describe("The embedding model the stored passages were embedded with."),
});

// Admin-only write tool. A company admin adds a sales policy document, or
// replaces an existing one atomically: the document is split into one passage
// per numbered rule, every rule is embedded with the active model, and the old
// version (with its passages) is deleted and replaced in one tenant transaction.
export function registerAddPolicyDocument(
  server: McpServer,
  tenant: Tenant,
  db: TenantDatabase,
  env: PolicyToolEnv,
): void {
  server.registerTool(
    "add_policy_document",
    {
      title: "Add or replace policy document",
      description:
        "Add a sales policy document for the current company, or replace an existing document with the same documentId. " +
        "Only a company admin can use it; members get a 403 error. " +
        "Write the content as numbered rules, one per line (for example \"1. Standard discount: ...\"); " +
        "each rule becomes a searchable passage with its line number, so search_sales_policy can cite it. " +
        "Replacing a document removes its old passages and inserts the new ones atomically, so no stale lines remain. " +
        "Limits: documentId up to 64 characters, title up to 120 characters, content up to 12,000 characters, " +
        "at most 100 rules, and each rule up to 1,000 characters.",
      inputSchema: AddPolicyDocumentInput,
      outputSchema: AddPolicyDocumentOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ documentId, title, content }) => {
      if (tenant.role !== "admin") {
        return toolError(
          "403 Forbidden: add_policy_document is for company admins only. Tell the user that only an admin can add or replace policy documents.",
        );
      }
      try {
        const embedder = createEmbedder(env);
        // Stored passages and later search questions must use the same model;
        // fail before writing if the active embedder reports a different one.
        assertSameEmbeddingModel(expectedEmbeddingModel(env), embedder.model);

        const result = await addPolicyDocument({
          authDb: env.AUTH_DB,
          db,
          tenant,
          embedder,
          input: { documentId, title, content },
        });

        const action = result.replaced ? "Replaced" : "Added";
        return {
          content: [
            {
              type: "text",
              text:
                `${action} policy document "${result.title}" (${result.documentId}) with ` +
                `${result.ruleCount} rule(s), lines ${result.lines[0]}-${result.lines[result.lines.length - 1]}. ` +
                `Passages were embedded with ${result.model}. search_sales_policy will cite these line numbers.`,
            },
          ],
          structuredContent: result,
        };
      } catch (err) {
        if (err instanceof AdminRequiredError) {
          return toolError(
            "403 Forbidden: your role in this company no longer allows adding or replacing policy documents. Tell the user that only an admin can do this.",
          );
        }
        if (err instanceof PolicyDocumentError) {
          return toolError(
            `${err.message} Nothing was written; the existing policy documents are unchanged.`,
          );
        }
        if (err instanceof EmbeddingError) {
          console.error(`org:${tenant.orgId}:add_policy_document embedding failed:`, err.message);
          return toolError(
            "add_policy_document could not embed the rules, so no policy document was written. " +
              "Tell the user the document was not saved and to try again later.",
          );
        }
        return databaseFailure("add_policy_document", err, "Try again in a moment.", tenant.orgId);
      }
    },
  );
}
