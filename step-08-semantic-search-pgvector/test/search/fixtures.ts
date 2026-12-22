import { env } from "cloudflare:test";
import { createTenantRouter } from "../../src/tenant/router";
import { createTestEmbedder, validateEmbeddingVectors } from "../../src/embeddings/embed";
import { POLICY_COMPANIES } from "../../src/embeddings/policies";
import { seedCompanyContent } from "../../src/embeddings/seed";
import { toVectorLiteral } from "../../src/search/retrieval";
import type { TestUser } from "../helpers";
import { tenantOf } from "../tenancy/fixtures";

const db = createTenantRouter(env);

// Seeds one sample company's policy documents and product descriptions into a
// test user's company, exactly as `npm run embed` does. Product rows must exist
// first, because seeding fills in their description and embedding.
export async function seedCompany(
  user: TestUser,
  companyIndex: 0 | 1,
  products: { productId: string; productName: string }[] = [],
): Promise<void> {
  if (products.length > 0) {
    await db.withTenant(tenantOf(user), async (client) => {
      await client.query(
        `INSERT INTO public.categories (org_id, category_id, category_name)
         VALUES (current_setting('app.tenant_id', true), $1, $2)
         ON CONFLICT (org_id, category_id) DO NOTHING`,
        ["seed-cat", "Seed Category"],
      );
      for (const product of products) {
        await client.query(
          `INSERT INTO public.products (org_id, product_id, product_name, category_id, unit_price)
           VALUES (current_setting('app.tenant_id', true), $1, $2, $3, $4)
           ON CONFLICT (org_id, product_id) DO NOTHING`,
          [product.productId, product.productName, "seed-cat", "10.00"],
        );
      }
    });
  }

  await seedCompanyContent(
    db,
    tenantOf(user),
    POLICY_COMPANIES[companyIndex]!,
    createTestEmbedder(),
  );
}

// Seeds products whose descriptions are not in the sample seed map, such as
// SKU-coded items for the hybrid word-match test, with test embeddings.
export async function seedProductsWithDescriptions(
  user: TestUser,
  products: { productId: string; productName: string; description: string }[],
): Promise<void> {
  const embedder = createTestEmbedder();
  const vectors = validateEmbeddingVectors(
    await embedder.embed(products.map((product) => product.description)),
    products.length,
    embedder.model,
  );
  await db.withTenant(tenantOf(user), async (client) => {
    await client.query(
      `INSERT INTO public.categories (org_id, category_id, category_name)
       VALUES (current_setting('app.tenant_id', true), $1, $2)
       ON CONFLICT (org_id, category_id) DO NOTHING`,
      ["sku-cat", "SKU Category"],
    );
    for (let i = 0; i < products.length; i++) {
      const product = products[i]!;
      await client.query(
        `INSERT INTO public.products
           (org_id, product_id, product_name, category_id, unit_price, description, description_embedding)
         VALUES (current_setting('app.tenant_id', true), $1, $2, $3, $4, $5, $6::vector)
         ON CONFLICT (org_id, product_id) DO UPDATE
           SET product_name = EXCLUDED.product_name,
               description = EXCLUDED.description,
               description_embedding = EXCLUDED.description_embedding`,
        [
          product.productId,
          product.productName,
          "sku-cat",
          "10.00",
          product.description,
          toVectorLiteral(vectors[i]!),
        ],
      );
    }
  });
}
