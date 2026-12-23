// Retrieval helpers for semantic search (step 08).
//
// A question is embedded with the same model that embedded the stored passages
// (see src/embeddings/embed.ts). pgvector's cosine distance operator `<=>` is
// turned into a similarity with `1 - distance`, so 1 means identical direction
// and 0 means unrelated. A minimum similarity keeps unrelated questions from
// returning a nearest neighbour that only looks plausible: below the threshold
// the tools abstain instead of guessing.
//
// Every query filters on `org_id = current_setting('app.tenant_id', true)` as
// well as relying on forced row-level security, so one company can never read
// another company's passages or products.

import type { Client } from "pg";
import type { TenantDatabase } from "../tenant/router.ts";
import type { Tenant } from "../tenant/tenant.ts";
import {
  validateEmbeddingVectors,
  type Embedder,
  type EmbeddingEnv,
} from "../embeddings/embed.ts";

// How many matches a search tool returns at most. Small enough to stay inside a
// model's context, and enough to cover a rule plus its exception.
export const MAX_SEARCH_RESULTS = 3;

// Measured against the real bge-m3 model in Stage 7: answerable questions score
// 0.72-0.84 while off-topic questions peak at 0.50, so 0.6 separates them. It is
// a named constant (not a tool argument) so the model cannot lower it to get an
// answer. With the deterministic test embedder a relevant question scores about
// 0.35-0.67 and an unrelated one below 0.20, so tests set 0.3.
export const DEFAULT_SIMILARITY_THRESHOLD = 0.6;

export type SearchEnv = EmbeddingEnv & {
  // Optional per-environment override for the threshold, for tuning in Stage 7.
  SEARCH_SIMILARITY_THRESHOLD?: string;
};

export type PolicyMatch = {
  documentId: string;
  title: string;
  line: number;
  content: string;
  similarity: number;
  citation: string;
};

export type ProductMatch = {
  productId: string;
  productName: string;
  categoryId: string;
  unitPrice: string;
  description: string;
  similarity: number;
  wordMatch: boolean;
  citation: string;
};

// Reads the similarity threshold from the environment, falling back to the
// named constant. A malformed value is logged and ignored rather than silently
// changing how search behaves.
export function resolveSimilarityThreshold(env: SearchEnv = {}): number {
  const raw = (env.SEARCH_SIMILARITY_THRESHOLD ?? "").trim();
  if (!raw) return DEFAULT_SIMILARITY_THRESHOLD;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < -1 || value > 1) {
    console.warn(
      `SEARCH_SIMILARITY_THRESHOLD must be a number from -1 to 1; got "${raw}". ` +
        `Using ${DEFAULT_SIMILARITY_THRESHOLD}.`,
    );
    return DEFAULT_SIMILARITY_THRESHOLD;
  }
  return value;
}

// pgvector accepts a vector literal such as "[0.1,0.2,...]".
export function toVectorLiteral(vector: number[]): string {
  return `[${vector.join(",")}]`;
}

// Embeds one search question and checks the result with the same 1,024-number
// guard used for stored passages, so a broken or wrong-model reply fails here
// instead of being compared against the database.
export async function embedQuery(embedder: Embedder, query: string): Promise<number[]> {
  const vectors = await embedder.embed([query]);
  const [vector] = validateEmbeddingVectors(vectors, 1, embedder.model);
  if (!vector) {
    throw new Error(`Embedding model "${embedder.model}" returned no vector for the search question.`);
  }
  return vector;
}

type PolicyRow = {
  document_id: string;
  title: string;
  line: number;
  content: string;
  similarity: number;
};

// Returns the nearest policy passages for the signed-in company, best first.
// Passages below `threshold` are dropped, so an unrelated question returns an
// empty list and the tool abstains.
export async function searchPolicyPassages(
  db: TenantDatabase,
  tenant: Tenant,
  embedder: Embedder,
  query: string,
  threshold: number,
): Promise<PolicyMatch[]> {
  const vector = await embedQuery(embedder, query);
  return db.withTenant(tenant, async (client: Client) => {
    // In a shared database the HNSW index spans every company, and pgvector
    // applies the org_id filter after scanning index candidates. Iterative scans
    // keep fetching until enough rows for this company pass the filter; strict
    // order keeps the nearest distances exact. Without it, a large shared table
    // could return too few rows for a company. PostgreSQL ignores this setting
    // when it chooses the exact (org-scoped) scan at small table sizes.
    await client.query("SELECT set_config('hnsw.iterative_scan', 'strict_order', true)");

    // Pick the nearest passages first (so the inner query can use the HNSW
    // index on `embedding <=> $1`), then apply the similarity threshold. The
    // result is identical to filtering before the limit because similarity
    // decreases with distance: if any of the top 3 falls below the threshold,
    // every farther row does too. A materialized CTE gives pgvector the query
    // shape its iterative scan expects and keeps the outer filter and ordering.
    const result = await client.query<PolicyRow>(
      `WITH nearest AS MATERIALIZED (
         SELECT p.document_id,
                d.title,
                p.line,
                p.content,
                p.embedding <=> $1::vector AS distance
           FROM public.policy_passages p
           JOIN public.policy_documents d
             ON d.org_id = p.org_id
            AND d.document_id = p.document_id
          WHERE p.org_id = current_setting('app.tenant_id', true)
          ORDER BY p.embedding <=> $1::vector, p.document_id, p.line
          LIMIT $3
       )
       SELECT document_id,
              title,
              line,
              content,
              1 - distance AS similarity
         FROM nearest
        WHERE 1 - distance >= $2
        ORDER BY similarity DESC, document_id, line`,
      [toVectorLiteral(vector), threshold, MAX_SEARCH_RESULTS],
    );
    return result.rows.map((row) => ({
      documentId: row.document_id,
      title: row.title,
      line: row.line,
      content: row.content,
      similarity: row.similarity,
      citation: `${row.title} (${row.document_id}) line ${row.line}`,
    }));
  });
}

type ProductRow = {
  product_id: string;
  product_name: string;
  category_id: string;
  unit_price: string;
  description: string;
  similarity: number;
  word_match: boolean;
};

// Returns the nearest products by description for the signed-in company, best
// first, with search by words alongside search by meaning. A row qualifies if
// its description embedding clears the similarity threshold OR its product ID,
// name or description matches the query's words through PostgreSQL full-text
// search, so exact SKU/product codes still work when their description does not
// contain the code. Exact word matches rank first, then vector similarity. Rows
// without a description or embedding are skipped, because there is nothing to
// compare against.
export async function searchProducts(
  db: TenantDatabase,
  tenant: Tenant,
  embedder: Embedder,
  query: string,
  threshold: number,
): Promise<ProductMatch[]> {
  const vector = await embedQuery(embedder, query);
  return db.withTenant(tenant, async (client: Client) => {
    const result = await client.query<ProductRow>(
      `SELECT product_id,
              product_name,
              category_id,
              unit_price,
              description,
              similarity,
              word_match
         FROM (
           SELECT p.product_id,
                  p.product_name,
                  p.category_id,
                  p.unit_price::text AS unit_price,
                  p.description,
                  1 - (p.description_embedding <=> $1::vector) AS similarity,
                  to_tsvector(
                    'simple',
                    concat_ws(' ', p.product_id, p.product_name, p.description)
                  ) @@ websearch_to_tsquery('simple', $2) AS word_match
             FROM public.products p
            WHERE p.org_id = current_setting('app.tenant_id', true)
              AND p.description IS NOT NULL
              AND p.description_embedding IS NOT NULL
         ) candidates
        WHERE similarity >= $3 OR word_match
        ORDER BY word_match DESC, similarity DESC, product_id
        LIMIT $4`,
      [toVectorLiteral(vector), query, threshold, MAX_SEARCH_RESULTS],
    );
    return result.rows.map((row) => ({
      productId: row.product_id,
      productName: row.product_name,
      categoryId: row.category_id,
      unitPrice: row.unit_price,
      description: row.description,
      similarity: row.similarity,
      wordMatch: row.word_match,
      citation: `${row.product_name} (${row.product_id})`,
    }));
  });
}
