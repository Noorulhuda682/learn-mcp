import { describe, expect, it } from "vitest";
import { callToolAs, readReply, signInNewUser, type TestUser } from "../helpers";
import { seedCompany, seedProductsWithDescriptions } from "./fixtures";

type ProductMatch = {
  productId: string;
  productName: string;
  categoryId: string;
  unitPrice: string;
  description: string;
  similarity: number;
  wordMatch: boolean;
  citation: string;
};

type ProductResult = {
  query: string;
  threshold: number;
  matches: ProductMatch[];
  message: string;
};

async function findProducts(
  user: TestUser,
  id: number,
  query: string,
): Promise<{ reply: Awaited<ReturnType<typeof readReply>>; result: ProductResult }> {
  const reply = await readReply(await callToolAs(user, id, "find_products", { query }));
  return { reply, result: reply.result.structuredContent as ProductResult };
}

describe("find_products", () => {
  it("finds a product by its description and cites the product and source", async () => {
    const user = await signInNewUser();
    await seedCompany(user, 0, [
      { productId: "vaccine-cooler", productName: "Vaccine Cooler" },
    ]);

    const { reply, result } = await findProducts(
      user,
      1,
      "I need a cooler to keep vaccines cold during delivery",
    );

    expect(reply.result.isError).toBeUndefined();
    expect(result.matches.length).toBeGreaterThan(0);
    expect(result.matches.length).toBeLessThanOrEqual(3);

    const top = result.matches[0]!;
    expect(top.productId).toBe("vaccine-cooler");
    expect(top.productName).toBe("Vaccine Cooler");
    expect(top.description).toContain("cold-storage cooler");
    expect(top.similarity).toBeGreaterThanOrEqual(result.threshold);
    expect(top.citation).toBe("Vaccine Cooler (vaccine-cooler)");

    // The text reply names the catalogue as the source and includes the price.
    expect(reply.result.content[0]!.text).toContain("catalogue");
    expect(reply.result.content[0]!.text).toContain("unit price 10.00");
  });

  it("searches only the signed-in company's catalogue", async () => {
    const acme = await signInNewUser();
    const globex = await signInNewUser();
    await seedCompany(acme, 0, [
      { productId: "vaccine-cooler", productName: "Vaccine Cooler" },
    ]);
    await seedCompany(globex, 1, [
      { productId: "espresso-machine", productName: "Espresso Machine" },
    ]);

    const acmeEspresso = await findProducts(
      acme,
      1,
      "an espresso machine for the office kitchen",
    );
    const globexEspresso = await findProducts(
      globex,
      2,
      "an espresso machine for the office kitchen",
    );

    // Acme does not sell an espresso machine, so it must not see Globex's row.
    expect(acmeEspresso.result.matches).toEqual([]);
    expect(acmeEspresso.result.message).toMatch(/no matching products/i);
    expect(JSON.stringify(acmeEspresso.result)).not.toContain("espresso-machine");
    expect(JSON.stringify(acmeEspresso.result)).not.toContain(globex.orgId);

    expect(globexEspresso.result.matches[0]!.productId).toBe("espresso-machine");
    expect(globexEspresso.result.matches[0]!.description).toContain("espresso machine");
    expect(JSON.stringify(globexEspresso.result)).not.toContain("vaccine-cooler");
    expect(JSON.stringify(globexEspresso.result)).not.toContain(acme.orgId);
  });

  it("returns an explicit empty result when a company has no matching product", async () => {
    const user = await signInNewUser();
    await seedCompany(user, 0, [
      { productId: "laptop-pro", productName: "Pro Laptop" },
    ]);

    const { reply, result } = await findProducts(
      user,
      1,
      "a cooler that keeps vaccines cold",
    );

    expect(reply.result.isError).toBeUndefined();
    expect(result.matches).toEqual([]);
    expect(result.message).toMatch(/no matching products/i);
    expect(result.message).toMatch(/do not invent/i);
    expect(reply.result.content[0]!.text).toMatch(/no matching products/i);
  });

  it("finds an exact SKU code by full-text word match even when vector similarity is below the threshold", async () => {
    const acme = await signInNewUser();
    const globex = await signInNewUser();
    await seedProductsWithDescriptions(acme, [
      {
        productId: "SKU-4471-B",
        productName: "Replacement Water Filter Cartridge",
        description: "A replacement water filter cartridge for countertop water dispensers.",
      },
      {
        productId: "SKU-2290-K",
        productName: "Insulated Shipping Liner",
        description: "A reusable insulated liner that keeps chilled food cold during local delivery.",
      },
    ]);
    await seedProductsWithDescriptions(globex, [
      {
        productId: "SKU-4471-B",
        productName: "Globex Own Cartridge",
        description: "A different cartridge sold only by Globex.",
      },
    ]);

    const { reply, result } = await findProducts(acme, 1, "SKU-4471-B");
    expect(reply.result.isError).toBeUndefined();
    expect(result.matches.length).toBeGreaterThan(0);
    const top = result.matches[0]!;
    expect(top.productId).toBe("SKU-4471-B");
    expect(top.productName).toBe("Replacement Water Filter Cartridge");
    expect(top.wordMatch).toBe(true);
    expect(top.similarity).toBeLessThan(result.threshold);
    expect(top.citation).toBe("Replacement Water Filter Cartridge (SKU-4471-B)");
    expect(result.message).toMatch(/matched by product code or words/i);
    // The same SKU at Globex is a separate row and never appears for Acme.
    expect(JSON.stringify(result)).not.toContain("Globex");

    const otherSku = await findProducts(acme, 2, "SKU-2290-K");
    expect(otherSku.result.matches[0]!.productId).toBe("SKU-2290-K");
    expect(otherSku.result.matches[0]!.wordMatch).toBe(true);

    const globexSku = await findProducts(globex, 3, "SKU-4471-B");
    expect(globexSku.result.matches[0]!.productName).toBe("Globex Own Cartridge");
    expect(JSON.stringify(globexSku.result)).not.toContain("Replacement Water Filter Cartridge");
  });
});
