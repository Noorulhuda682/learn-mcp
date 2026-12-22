import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Tenant } from "../tenant/tenant";
import type { TenantDatabase } from "../tenant/router";
import { createEmbedder, EmbeddingError, type EmbeddingEnv } from "../embeddings/embed";
import { resolveSimilarityThreshold, searchProducts } from "../search/retrieval";
import { databaseFailure, toolError } from "./errors";

// Input for find_products. As with every tool, the company comes from the
// verified tenant, not from the arguments.
const FindProductsInput = z.object({
  query: z
    .string()
    .trim()
    .min(3, "Describe the product you are looking for, for example: a cooler for vaccines.")
    .max(500, "Keep the description under 500 characters.")
    .describe(
      "What the customer needs, in plain English, for example: a cooler that keeps vaccines cold during delivery.",
    ),
});

const ProductMatchOutput = z.object({
  productId: z.string().describe("The product ID."),
  productName: z.string().describe("The product name."),
  categoryId: z.string().describe("The product's category ID."),
  unitPrice: z.string().describe("The unit price as stored, for example 199.00."),
  description: z.string().describe("The product description that matched. Quote only this text."),
  similarity: z.number().describe("Cosine similarity between the query and this description, from -1 to 1."),
  wordMatch: z
    .boolean()
    .describe(
      "True when the query's words matched the product's ID, name or description by PostgreSQL full-text search (for example an exact SKU code).",
    ),
  citation: z
    .string()
    .describe('Ready-made source label such as "Vaccine Cooler (vaccine-cooler)".'),
});

const FindProductsOutput = z.object({
  query: z.string().describe("The need that was searched."),
  threshold: z
    .number()
    .describe(
      "The minimum description similarity for a meaning match; exact product-code or word matches are also returned.",
    ),
  matches: z.array(ProductMatchOutput).describe("Up to three matching products, best first."),
  message: z.string().describe("What to tell the user, including that results come from the product catalogue."),
});

// Read-only search over the signed-in company's product descriptions: by
// meaning through pgvector, plus an exact word match through PostgreSQL
// full-text search for product codes such as SKUs. Every query runs inside the
// tenant transaction and filters on the company, so another company's catalogue
// is never searched. No match returns an explicit empty result, not a weak guess.
export function registerFindProducts(
  server: McpServer,
  tenant: Tenant,
  db: TenantDatabase,
  env: EmbeddingEnv,
): void {
  server.registerTool(
    "find_products",
    {
      title: "Find products by meaning or product code",
      description:
        "Search this company's product catalogue by meaning and by product code, for example \"a cooler for vaccines\", " +
        "\"a laptop for design work\" or an exact SKU such as \"SKU-4471-B\". Returns up to three products with " +
        "their description and similarity, drawn only from the product descriptions in this company's catalogue. " +
        "If nothing matches, tell the user no matching products were found; do not invent " +
        "products or prices. Cite a product by its name and product ID.",
      inputSchema: FindProductsInput,
      outputSchema: FindProductsOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ query }) => {
      try {
        const threshold = resolveSimilarityThreshold(env);
        const embedder = createEmbedder(env);
        const matches = await searchProducts(db, tenant, embedder, query, threshold);

        if (matches.length === 0) {
          const message =
            "No product description in this company's catalogue matched the request. Tell the " +
            "user no matching products were found, and do not invent products or prices.";
          return {
            content: [{ type: "text", text: message }],
            structuredContent: { query, threshold, matches: [], message },
          };
        }

        const wordMatched = matches.filter((match) => match.wordMatch).length;
        const message =
          `Found ${matches.length} matching product(s) in this company's catalogue` +
          (wordMatched > 0 ? ` (${wordMatched} matched by product code or words)` : "") +
          ". Use only these products and prices, and cite each product by its name and product ID.";
        const text = [
          message,
          ...matches.map(
            (match) =>
              `- ${match.citation}: ${match.description} (unit price ${match.unitPrice})`,
          ),
        ].join("\n");
        return {
          content: [{ type: "text", text }],
          structuredContent: { query, threshold, matches, message },
        };
      } catch (err) {
        if (err instanceof EmbeddingError) {
          console.error(`org:${tenant.orgId}:find_products embedding failed:`, err.message);
          return toolError(
            "find_products could not turn the request into a search vector, so no product " +
              "search ran. Tell the user product search is temporarily unavailable and to try again later.",
          );
        }
        return databaseFailure("find_products", err, "Try again in a moment.", tenant.orgId);
      }
    },
  );
}
