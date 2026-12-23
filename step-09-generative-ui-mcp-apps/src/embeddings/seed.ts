// Seeds a company's policy documents and product descriptions with embeddings.
//
// Embeddings are computed before the database transaction starts, so a slow
// Workers AI call never holds a transaction open. The writes themselves run
// inside TenantDatabase.withTenant(), which sets app.tenant_id for that
// transaction; forced RLS then accepts only rows for that company.

import type { Client } from "pg";
import type { TenantDatabase } from "../tenant/router.ts";
import type { Tenant } from "../tenant/tenant.ts";
import {
  validateEmbeddingVectors,
  type Embedder,
} from "./embed.ts";
import { splitNumberedRules, type SeedCompany } from "./policies.ts";

export type PreparedDocument = {
  documentId: string;
  title: string;
  passages: { line: number; content: string; embedding: number[] }[];
};

export type PreparedProduct = {
  productId: string;
  description: string;
  embedding: number[];
};

export type PreparedCompanySeed = {
  company: SeedCompany;
  model: string;
  documents: PreparedDocument[];
  products: PreparedProduct[];
};

export type SeedCompanyResult = {
  orgId: string;
  company: string;
  model: string;
  documents: number;
  passages: number;
  productsUpdated: number;
};

function vectorLiteral(vector: number[]): string {
  return `[${vector.join(",")}]`;
}

// Splits every document into one passage per numbered rule and embeds all
// rules and product descriptions with the one active embedder.
export async function prepareCompanySeed(
  company: SeedCompany,
  embedder: Embedder,
): Promise<PreparedCompanySeed> {
  const texts: string[] = [];
  const pendingDocuments = company.documents.map((document) => ({
    documentId: document.documentId,
    title: document.title,
    passages: splitNumberedRules(document.content).map((rule) => {
      const textIndex = texts.length;
      texts.push(rule.content);
      return { line: rule.line, content: rule.content, textIndex };
    }),
  }));
  const pendingProducts = Object.entries(company.productDescriptions).map(
    ([productId, description]) => {
      const textIndex = texts.length;
      texts.push(description);
      return { productId, description, textIndex };
    },
  );

  const rawVectors = texts.length === 0 ? [] : await embedder.embed(texts);
  const vectors = validateEmbeddingVectors(rawVectors, texts.length, embedder.model);

  return {
    company,
    model: embedder.model,
    documents: pendingDocuments.map((document) => ({
      documentId: document.documentId,
      title: document.title,
      passages: document.passages.map((passage) => ({
        line: passage.line,
        content: passage.content,
        embedding: vectors[passage.textIndex]!,
      })),
    })),
    products: pendingProducts.map((product) => ({
      productId: product.productId,
      description: product.description,
      embedding: vectors[product.textIndex]!,
    })),
  };
}

// Writes one prepared company seed inside an already-open tenant transaction.
// Existing policy documents with the same IDs are replaced atomically; product
// rows that match the sample IDs get their description and embedding updated.
export async function writePreparedCompanySeed(
  client: Client,
  prepared: PreparedCompanySeed,
): Promise<number> {
  for (const document of prepared.documents) {
    await client.query(
      `DELETE FROM public.policy_documents
       WHERE org_id = current_setting('app.tenant_id', true)
         AND document_id = $1`,
      [document.documentId],
    );
    await client.query(
      `INSERT INTO public.policy_documents (org_id, document_id, title)
       VALUES (current_setting('app.tenant_id', true), $1, $2)`,
      [document.documentId, document.title],
    );
    for (const passage of document.passages) {
      await client.query(
        `INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding)
         VALUES (current_setting('app.tenant_id', true), $1, $2, $3, $4::vector)`,
        [document.documentId, passage.line, passage.content, vectorLiteral(passage.embedding)],
      );
    }
  }

  let productsUpdated = 0;
  for (const product of prepared.products) {
    const result = await client.query(
      `UPDATE public.products
       SET description = $1,
           description_embedding = $2::vector
       WHERE org_id = current_setting('app.tenant_id', true)
         AND product_id = $3`,
      [product.description, vectorLiteral(product.embedding), product.productId],
    );
    productsUpdated += result.rowCount ?? 0;
  }
  return productsUpdated;
}

export async function seedCompanyContent(
  db: TenantDatabase,
  tenant: Tenant,
  company: SeedCompany,
  embedder: Embedder,
): Promise<SeedCompanyResult> {
  const prepared = await prepareCompanySeed(company, embedder);
  const productsUpdated = await db.withTenant(tenant, (client) =>
    writePreparedCompanySeed(client, prepared),
  );
  return {
    orgId: tenant.orgId,
    company: company.name,
    model: prepared.model,
    documents: prepared.documents.length,
    passages: prepared.documents.reduce((sum, doc) => sum + doc.passages.length, 0),
    productsUpdated,
  };
}
