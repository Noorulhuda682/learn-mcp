import { describe, expect, it } from "vitest";
import {
  POLICY_COMPANIES,
  PolicyDocumentFormatError,
  SAMPLE_PRODUCT_DESCRIPTIONS,
  splitNumberedRules,
} from "../../src/embeddings/policies";

describe("numbered policy splitting", () => {
  it("splits one passage per numbered rule with stable 1-based lines", () => {
    const rules = splitNumberedRules(
      "1. First rule.\n\n2) Second rule.\n  3. Third rule.  ",
    );
    expect(rules).toEqual([
      { line: 1, content: "First rule." },
      { line: 2, content: "Second rule." },
      { line: 3, content: "Third rule." },
    ]);
  });

  it("rejects unnumbered lines and empty documents", () => {
    expect(() => splitNumberedRules("A heading without a rule number")).toThrow(
      PolicyDocumentFormatError,
    );
    expect(() => splitNumberedRules("   \n\n")).toThrow(/no numbered rules/);
  });
});

describe("seed policies for two companies", () => {
  it("gives each company discounts, returns and credit terms as numbered rules", () => {
    expect(POLICY_COMPANIES).toHaveLength(2);
    for (const company of POLICY_COMPANIES) {
      expect(company.documents.map((document) => document.documentId).sort()).toEqual([
        "credit-terms.md",
        "discounts.md",
        "returns.md",
      ]);
      for (const document of company.documents) {
        const rules = splitNumberedRules(document.content);
        expect(rules.length).toBeGreaterThanOrEqual(3);
        expect(rules.map((rule) => rule.line)).toEqual(rules.map((_, index) => index + 1));
      }
      expect(Object.keys(company.productDescriptions)).toEqual(
        Object.keys(SAMPLE_PRODUCT_DESCRIPTIONS),
      );
    }
  });

  it("gives one company a strictly lower standard new-customer discount limit", () => {
    const limits = POLICY_COMPANIES.map((company) => {
      const discounts = company.documents.find((document) => document.documentId === "discounts.md");
      expect(discounts).toBeDefined();
      const firstRule = splitNumberedRules(discounts!.content)[0]!;
      const match = /at most (\d+)% off list price/.exec(firstRule.content);
      expect(match).not.toBeNull();
      return Number(match![1]);
    });
    expect(limits[0]).toBe(10);
    expect(limits[1]).toBe(15);
    expect(limits[0]).toBeLessThan(limits[1]!);
  });
});
