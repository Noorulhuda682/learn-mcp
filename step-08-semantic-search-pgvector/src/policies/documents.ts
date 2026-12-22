// Admin writes of policy documents (step 08).
//
// A document is a list of numbered rules. Each rule becomes one passage with its
// own embedding and 1-based line number, which is what search_sales_policy cites.
// A write replaces the whole document for the signed-in company in ONE tenant
// transaction: the old document is deleted (its passages cascade), then the new
// document and passages are inserted. If anything fails, the transaction rolls
// back and the previous version is untouched.
//
// Authority is re-checked against the auth database right before the write, so a
// demoted admin or a removed member cannot write with a token issued earlier.

import type { Client } from "pg";
import { AdminRequiredError, currentRole, type Tenant } from "../tenant/tenant";
import type { TenantDatabase } from "../tenant/router";
import {
  validateEmbeddingVectors,
  type Embedder,
} from "../embeddings/embed";
import { PolicyDocumentFormatError, splitNumberedRules, type PolicyRule } from "../embeddings/policies";
import { toVectorLiteral } from "../search/retrieval";

export const MAX_POLICY_DOCUMENT_ID_CHARS = 64;
export const POLICY_DOCUMENT_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const MAX_POLICY_TITLE_CHARS = 120;
export const MAX_POLICY_DOCUMENT_CHARS = 12_000;
export const MAX_POLICY_RULES = 100;
export const MAX_POLICY_RULE_CHARS = 1_000;

// A recoverable problem with the document the admin sent (bad format, too many
// rules, a rule that is too long). The tool replies with this message as-is.
export class PolicyDocumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PolicyDocumentError";
  }
}

export type AddPolicyDocumentInput = {
  documentId: string;
  title: string;
  content: string;
};

export type PreparedPolicyDocument = {
  documentId: string;
  title: string;
  model: string;
  rules: { line: number; content: string; embedding: number[] }[];
};

export type AddPolicyDocumentResult = {
  documentId: string;
  title: string;
  replaced: boolean;
  ruleCount: number;
  lines: number[];
  model: string;
};

// Enforces the same limits as the tool's Zod schema, so a direct caller (or a
// future transport) gets the same clear errors.
export function validatePolicyDocumentInput(input: AddPolicyDocumentInput): AddPolicyDocumentInput {
  const documentId = input.documentId.trim();
  const title = input.title.trim();
  const content = input.content.trim();

  if (documentId.length === 0) {
    throw new PolicyDocumentError("documentId is required, for example discounts.md.");
  }
  if (documentId.length > MAX_POLICY_DOCUMENT_ID_CHARS) {
    throw new PolicyDocumentError(
      `documentId is ${documentId.length} characters; use ${MAX_POLICY_DOCUMENT_ID_CHARS} characters or fewer.`,
    );
  }
  if (!POLICY_DOCUMENT_ID_PATTERN.test(documentId)) {
    throw new PolicyDocumentError(
      "documentId must use lowercase letters, numbers, dots, dashes or underscores, " +
        "start with a letter or number, and look like discounts.md.",
    );
  }
  if (title.length === 0) {
    throw new PolicyDocumentError("title is required, for example Discount policy.");
  }
  if (title.length > MAX_POLICY_TITLE_CHARS) {
    throw new PolicyDocumentError(
      `title is ${title.length} characters; use ${MAX_POLICY_TITLE_CHARS} characters or fewer.`,
    );
  }
  if (content.length === 0) {
    throw new PolicyDocumentError("content is required: one numbered rule per line.");
  }
  if (content.length > MAX_POLICY_DOCUMENT_CHARS) {
    throw new PolicyDocumentError(
      `The policy document is too large: ${content.length} characters exceeds the ` +
        `${MAX_POLICY_DOCUMENT_CHARS.toLocaleString("en-US")}-character limit. ` +
        "Shorten the rules or split the policy into separate documents.",
    );
  }
  return { documentId, title, content };
}

// Splits content into numbered rules and enforces the per-document and per-rule
// limits. Format errors from splitNumberedRules become PolicyDocumentError with
// a hint the admin can act on.
export function parsePolicyDocumentRules(content: string): PolicyRule[] {
  let rules: PolicyRule[];
  try {
    rules = splitNumberedRules(content);
  } catch (err) {
    if (err instanceof PolicyDocumentFormatError) {
      throw new PolicyDocumentError(
        `The policy document is not valid: ${err.message} ` +
          'Put one numbered rule per line, for example "1. Standard discount: ...".',
      );
    }
    throw err;
  }

  if (rules.length > MAX_POLICY_RULES) {
    throw new PolicyDocumentError(
      `The policy document has ${rules.length} rules; the limit is ${MAX_POLICY_RULES}. ` +
        "Split it into smaller documents.",
    );
  }
  for (const rule of rules) {
    if (rule.content.length > MAX_POLICY_RULE_CHARS) {
      throw new PolicyDocumentError(
        `Rule ${rule.line} is ${rule.content.length} characters; each rule must be ` +
          `${MAX_POLICY_RULE_CHARS} characters or fewer. Shorten that rule.`,
      );
    }
  }
  return rules;
}

// Validates, splits and embeds a document before any transaction opens, so a
// slow Workers AI call never holds database locks. Every returned vector is
// checked for exactly 1,024 finite numbers and the expected count.
export async function preparePolicyDocument(
  input: AddPolicyDocumentInput,
  embedder: Embedder,
): Promise<PreparedPolicyDocument> {
  const validated = validatePolicyDocumentInput(input);
  const rules = parsePolicyDocumentRules(validated.content);
  const vectors = await embedder.embed(rules.map((rule) => rule.content));
  const embeddings = validateEmbeddingVectors(vectors, rules.length, embedder.model);
  return {
    documentId: validated.documentId,
    title: validated.title,
    model: embedder.model,
    rules: rules.map((rule, index) => ({
      line: rule.line,
      content: rule.content,
      embedding: embeddings[index]!,
    })),
  };
}

// Re-reads the caller's role from the auth database. The token is not trusted
// on its own: a removed or demoted admin loses this right on their next call.
export async function assertCurrentAdmin(
  authDb: D1Database | undefined,
  tenant: Tenant,
): Promise<void> {
  if (!authDb) throw new Error("AUTH_DB is not configured.");
  const role = await currentRole(authDb, tenant.userId, tenant.orgId);
  if (role !== "admin") throw new AdminRequiredError("add or replace policy documents");
}

// Replaces one policy document inside the caller's tenant transaction. The
// delete removes the old document (and cascades its passages), so no stale
// line numbers survive; the insert uses only the verified tenant's org_id.
export async function replacePolicyDocument(
  db: TenantDatabase,
  tenant: Tenant,
  prepared: PreparedPolicyDocument,
): Promise<AddPolicyDocumentResult> {
  return db.withTenant(tenant, async (client: Client) => {
    const existing = await client.query(
      `SELECT 1
         FROM public.policy_documents
        WHERE org_id = current_setting('app.tenant_id', true)
          AND document_id = $1`,
      [prepared.documentId],
    );
    const replaced = (existing.rowCount ?? 0) > 0;

    await client.query(
      `DELETE FROM public.policy_documents
        WHERE org_id = current_setting('app.tenant_id', true)
          AND document_id = $1`,
      [prepared.documentId],
    );
    await client.query(
      `INSERT INTO public.policy_documents (org_id, document_id, title, created_at, updated_at)
       VALUES (current_setting('app.tenant_id', true), $1, $2, now(), now())`,
      [prepared.documentId, prepared.title],
    );
    for (const rule of prepared.rules) {
      await client.query(
        `INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding)
         VALUES (current_setting('app.tenant_id', true), $1, $2, $3, $4::vector)`,
        [prepared.documentId, rule.line, rule.content, toVectorLiteral(rule.embedding)],
      );
    }

    return {
      documentId: prepared.documentId,
      title: prepared.title,
      replaced,
      ruleCount: prepared.rules.length,
      lines: prepared.rules.map((rule) => rule.line),
      model: prepared.model,
    };
  });
}

// The full admin write: check the current role, validate/split/embed, check the
// role again right before the write, then replace atomically in one transaction.
export async function addPolicyDocument(params: {
  authDb: D1Database | undefined;
  db: TenantDatabase;
  tenant: Tenant;
  embedder: Embedder;
  input: AddPolicyDocumentInput;
}): Promise<AddPolicyDocumentResult> {
  const { authDb, db, tenant, embedder, input } = params;
  // Check first so a non-admin spends no embedding call.
  await assertCurrentAdmin(authDb, tenant);
  const prepared = await preparePolicyDocument(input, embedder);
  // Re-check right before the write, so a demotion during embedding is caught.
  await assertCurrentAdmin(authDb, tenant);
  return replacePolicyDocument(db, tenant, prepared);
}
