import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Tenant } from "../tenant/tenant";
import type { TenantDatabase } from "../tenant/router";
import { createEmbedder, EmbeddingError, type EmbeddingEnv } from "../embeddings/embed";
import {
  resolveSimilarityThreshold,
  searchPolicyPassages,
} from "../search/retrieval";
import { databaseFailure, toolError } from "./errors";

// Input for search_sales_policy. The company and user come from the verified
// tenant, never from the arguments, so there is no company field to abuse.
const SearchSalesPolicyInput = z.object({
  query: z
    .string()
    .trim()
    .min(3, "Ask a full question, for example: Can I give a new customer a 15% discount?")
    .max(500, "Keep the question under 500 characters.")
    .describe(
      "The sales-policy question in plain English, for example: Can I give a new customer a 15% discount?",
    ),
});

const PolicyMatchOutput = z.object({
  documentId: z.string().describe("The policy document ID, for example discounts.md."),
  title: z.string().describe("The policy document title."),
  line: z.number().int().describe("The 1-based rule number (line) inside the document."),
  content: z.string().describe("The exact policy rule text. Quote only this text."),
  similarity: z.number().describe("Cosine similarity between the question and this passage, from -1 to 1."),
  citation: z
    .string()
    .describe('Ready-made citation such as "Discount policy (discounts.md) line 1".'),
});

const SearchSalesPolicyOutput = z.object({
  query: z.string().describe("The question that was searched."),
  abstained: z
    .boolean()
    .describe("True when no passage cleared the similarity threshold, so the policies do not cover the question."),
  threshold: z.number().describe("The minimum similarity a passage needed to be returned."),
  matches: z.array(PolicyMatchOutput).describe("Up to three matching policy passages, best first."),
  message: z.string().describe("What to tell the user, including how to cite the matches."),
});

// Read-only semantic search over the signed-in company's sales policies.
// Passages and the question are embedded with the same model, and every query
// runs inside the tenant transaction, so the company's rows are the only rows
// it can see. When nothing clears the threshold the tool abstains instead of
// returning a weak nearest neighbour.
export function registerSearchSalesPolicy(
  server: McpServer,
  tenant: Tenant,
  db: TenantDatabase,
  env: EmbeddingEnv,
): void {
  server.registerTool(
    "search_sales_policy",
    {
      title: "Search sales policies",
      description:
        "Search this company's sales policy documents by meaning (discounts, returns, credit terms). " +
        "Returns up to three matching rules with their document, line number and similarity. " +
        "If no rule matches, the reply says the company's policies do not cover the question: " +
        "tell the user that and do not guess. Always cite a match as " +
        '"<document title> (<documentId>) line <line>" and quote only the returned rule text.',
      inputSchema: SearchSalesPolicyInput,
      outputSchema: SearchSalesPolicyOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ query }) => {
      try {
        const threshold = resolveSimilarityThreshold(env);
        const embedder = createEmbedder(env);
        const matches = await searchPolicyPassages(db, tenant, embedder, query, threshold);

        if (matches.length === 0) {
          const message =
            "No policy passage matched this question, so this company's sales policies do not " +
            "cover it. Tell the user the policies do not cover the question, and do not guess " +
            "an answer or invent a rule.";
          return {
            content: [{ type: "text", text: message }],
            structuredContent: {
              query,
              abstained: true,
              threshold,
              matches: [],
              message,
            },
          };
        }

        const message =
          `Found ${matches.length} matching policy passage(s). Answer only from these passages, ` +
          'and cite each one as "<document title> (<documentId>) line <line>".';
        const text = [
          message,
          ...matches.map((match) => `- ${match.citation}: ${match.content}`),
        ].join("\n");
        return {
          content: [{ type: "text", text }],
          structuredContent: {
            query,
            abstained: false,
            threshold,
            matches,
            message,
          },
        };
      } catch (err) {
        if (err instanceof EmbeddingError) {
          console.error(
            `org:${tenant.orgId}:search_sales_policy embedding failed:`,
            err.message,
          );
          return toolError(
            "search_sales_policy could not turn the question into a search vector, so no policy " +
              "search ran. Tell the user policy search is temporarily unavailable and to try again later.",
          );
        }
        return databaseFailure(
          "search_sales_policy",
          err,
          "Try again in a moment.",
          tenant.orgId,
        );
      }
    },
  );
}
