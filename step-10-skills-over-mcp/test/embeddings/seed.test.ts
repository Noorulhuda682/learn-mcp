import { describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { createTenantRouter } from "../../src/tenant/router";
import { createTestEmbedder, TEST_EMBEDDING_MODEL } from "../../src/embeddings/embed";
import { POLICY_COMPANIES, SAMPLE_PRODUCT_DESCRIPTIONS } from "../../src/embeddings/policies";
import { seedCompanyContent } from "../../src/embeddings/seed";
import { signInNewUser, type TestUser } from "../helpers";
import { tenantOf } from "../tenancy/fixtures";

const db = createTenantRouter(env);

async function addSampleProducts(user: TestUser, productIds: string[]): Promise<void> {
  await db.withTenant(tenantOf(user), async (client) => {
    await client.query(
      `INSERT INTO public.categories (org_id, category_id, category_name)
       VALUES (current_setting('app.tenant_id', true), $1, $2)`,
      ["seed-cat", "Seed Category"],
    );
    for (const productId of productIds) {
      await client.query(
        `INSERT INTO public.products (org_id, product_id, product_name, category_id, unit_price)
         VALUES (current_setting('app.tenant_id', true), $1, $2, $3, $4)`,
        [productId, productId, "seed-cat", "10.00"],
      );
    }
  });
}

type StoredSummary = {
  documents: number;
  passages: number;
  dimensions: number[];
  discountPassages: string[];
  products: {
    productId: string;
    description: string | null;
    dimensions: number | null;
  }[];
};

async function readCompanyContent(user: TestUser): Promise<StoredSummary> {
  return db.withTenant(tenantOf(user), async (client) => {
    const docs = await client.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM public.policy_documents",
    );
    const passages = await client.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM public.policy_passages",
    );
    const passageDimensions = await client.query<{ dimensions: number }>(
      "SELECT vector_dims(embedding)::int AS dimensions FROM public.policy_passages",
    );
    const discounts = await client.query<{ content: string }>(
      `SELECT content FROM public.policy_passages
       WHERE document_id = 'discounts.md'
       ORDER BY line`,
    );
    const products = await client.query<{
      product_id: string;
      description: string | null;
      dimensions: number | null;
    }>(
      `SELECT product_id, description,
              CASE WHEN description_embedding IS NULL THEN NULL
                   ELSE vector_dims(description_embedding)::int END AS dimensions
       FROM public.products
       ORDER BY product_id`,
    );
    return {
      documents: Number(docs.rows[0]?.count ?? 0),
      passages: Number(passages.rows[0]?.count ?? 0),
      dimensions: passageDimensions.rows.map((row) => row.dimensions),
      discountPassages: discounts.rows.map((row) => row.content),
      products: products.rows.map((row) => ({
        productId: row.product_id,
        description: row.description,
        dimensions: row.dimensions,
      })),
    };
  });
}

describe("seeding policies and product descriptions per tenant", () => {
  it("writes inside tenant transactions, keeps companies apart and replaces on rerun", async () => {
    const acmeUser = await signInNewUser();
    const globexUser = await signInNewUser();
    const productIds = ["laptop-pro", "vaccine-cooler"];
    await addSampleProducts(acmeUser, productIds);
    await addSampleProducts(globexUser, productIds);

    const [acmeCompany, globexCompany] = POLICY_COMPANIES;
    const embedder = createTestEmbedder();

    const acmeResult = await seedCompanyContent(db, tenantOf(acmeUser), acmeCompany!, embedder);
    const globexResult = await seedCompanyContent(db, tenantOf(globexUser), globexCompany!, embedder);
    for (const result of [acmeResult, globexResult]) {
      expect(result.model).toBe(TEST_EMBEDDING_MODEL);
      expect(result.documents).toBe(3);
      expect(result.passages).toBe(9);
      expect(result.productsUpdated).toBe(2);
    }

    const acme = await readCompanyContent(acmeUser);
    const globex = await readCompanyContent(globexUser);
    expect(acme.documents).toBe(3);
    expect(acme.passages).toBe(9);
    expect(acme.dimensions.every((dimensions) => dimensions === 1024)).toBe(true);
    expect(acme.discountPassages.join("\n")).toContain("at most 10% off list price");
    expect(acme.discountPassages.join("\n")).not.toContain("at most 15% off list price");
    expect(globex.discountPassages.join("\n")).toContain("at most 15% off list price");

    for (const summary of [acme, globex]) {
      expect(summary.products).toEqual(
        productIds.map((productId) => ({
          productId,
          description: SAMPLE_PRODUCT_DESCRIPTIONS[productId],
          dimensions: 1024,
        })),
      );
    }

    // Even an explicit filter naming the other company's org_id sees no rows under forced RLS.
    const crossRows = await db.withTenant(tenantOf(acmeUser), async (client) => {
      const result = await client.query(
        "SELECT document_id FROM public.policy_passages WHERE org_id = $1",
        [globexUser.orgId],
      );
      return result.rows;
    });
    expect(crossRows).toEqual([]);

    // Re-running is idempotent: documents and passages are replaced, not duplicated.
    const rerun = await seedCompanyContent(db, tenantOf(acmeUser), acmeCompany!, embedder);
    expect(rerun.passages).toBe(9);
    const acmeAfterRerun = await readCompanyContent(acmeUser);
    expect(acmeAfterRerun.documents).toBe(3);
    expect(acmeAfterRerun.passages).toBe(9);
  });
});
