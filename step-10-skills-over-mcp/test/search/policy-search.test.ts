import { describe, expect, it } from "vitest";
import { callToolAs, readReply, signInNewUser, type TestUser } from "../helpers";
import { seedCompany } from "./fixtures";

type PolicyMatch = {
  documentId: string;
  title: string;
  line: number;
  content: string;
  similarity: number;
  citation: string;
};

type PolicyResult = {
  query: string;
  abstained: boolean;
  threshold: number;
  matches: PolicyMatch[];
  message: string;
};

async function searchPolicy(
  user: TestUser,
  id: number,
  query: string,
): Promise<{ reply: Awaited<ReturnType<typeof readReply>>; result: PolicyResult }> {
  const reply = await readReply(
    await callToolAs(user, id, "search_sales_policy", { query }),
  );
  return { reply, result: reply.result.structuredContent as PolicyResult };
}

describe("search_sales_policy", () => {
  it("returns a matching rule with its document, line and citation", async () => {
    const user = await signInNewUser();
    await seedCompany(user, 0);

    const { reply, result } = await searchPolicy(
      user,
      1,
      "What is the standard discount I can give a new customer?",
    );

    expect(reply.result.isError).toBeUndefined();
    expect(result.abstained).toBe(false);
    expect(result.matches.length).toBeGreaterThan(0);
    expect(result.matches.length).toBeLessThanOrEqual(3);

    const top = result.matches[0]!;
    expect(top.documentId).toBe("discounts.md");
    expect(top.title).toBe("Discount policy");
    expect(top.line).toBe(1);
    expect(top.content).toContain("at most 10% off list price to a new customer");
    expect(top.citation).toBe("Discount policy (discounts.md) line 1");
    expect(top.similarity).toBeGreaterThanOrEqual(result.threshold);

    // The text reply tells the model how to cite, and repeats the passage.
    expect(reply.result.content[0]!.text).toContain("line 1");
    expect(reply.result.content[0]!.text).toMatch(/cite each one/i);
    expect(reply.result.content[0]!.text).toContain(top.content);
  });

  it("gives each company its own rule for the same question and never the other company's", async () => {
    const acme = await signInNewUser();
    const globex = await signInNewUser();
    await seedCompany(acme, 0);
    await seedCompany(globex, 1);

    const acmeSearch = await searchPolicy(
      acme,
      1,
      "What is the standard discount I can give a new customer?",
    );
    const globexSearch = await searchPolicy(
      globex,
      2,
      "What is the standard discount I can give a new customer?",
    );

    expect(acmeSearch.result.matches[0]!.content).toContain(
      "at most 10% off list price to a new customer",
    );
    expect(acmeSearch.result.matches[0]!.content).not.toContain(
      "at most 15% off list price to a new customer",
    );
    expect(globexSearch.result.matches[0]!.content).toContain(
      "at most 15% off list price to a new customer",
    );
    expect(globexSearch.result.matches[0]!.content).not.toContain(
      "at most 10% off list price to a new customer",
    );

    // Neither company's reply mentions the other company at all.
    expect(JSON.stringify(acmeSearch.result)).not.toContain(globex.orgId);
    expect(JSON.stringify(globexSearch.result)).not.toContain(acme.orgId);

    // A different document follows the same rule: 30 days for Acme, 45 for Globex.
    const acmeReturns = await searchPolicy(
      acme,
      3,
      "How many days does a customer have to return unopened goods?",
    );
    const globexReturns = await searchPolicy(
      globex,
      4,
      "How many days does a customer have to return unopened goods?",
    );
    expect(acmeReturns.result.matches[0]!.documentId).toBe("returns.md");
    expect(acmeReturns.result.matches[0]!.content).toContain("within 30 days");
    expect(globexReturns.result.matches[0]!.content).toContain("within 45 days");
    expect(acmeReturns.result.matches[0]!.content).not.toContain("within 45 days");
  });

  it("abstains instead of guessing when no passage clears the threshold", async () => {
    const user = await signInNewUser();
    await seedCompany(user, 0);

    const { reply, result } = await searchPolicy(user, 1, "How do I reset my password?");

    expect(reply.result.isError).toBeUndefined();
    expect(result.abstained).toBe(true);
    expect(result.matches).toEqual([]);
    expect(result.message).toMatch(/do not cover/i);
    expect(reply.result.content[0]!.text).toMatch(/do not cover/i);
    expect(reply.result.content[0]!.text).toMatch(/do not guess/i);
  });

  it("abstains for a company with no policy documents rather than reading another company's", async () => {
    const emptyCompany = await signInNewUser();
    const seededCompany = await signInNewUser();
    await seedCompany(seededCompany, 0);

    const { result } = await searchPolicy(
      emptyCompany,
      1,
      "What is the standard discount I can give a new customer?",
    );

    expect(result.abstained).toBe(true);
    expect(result.matches).toEqual([]);
    expect(JSON.stringify(result)).not.toContain(seededCompany.orgId);
  });
});
