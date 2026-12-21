// Seed sales policies and sample product descriptions for Step 08.
//
// Each policy document is a short list of numbered rules. The seed script and
// the admin add_policy_document tool split a document into one passage per rule,
// keeping a stable 1-based line number for citations. The two seed companies
// differ on purpose: Acme Distributors has a lower standard discount limit
// (10%) than Globex Retail (15%), so a test or demo can ask both companies the
// same question and prove each gets its own rule.

export type PolicyRule = {
  line: number;
  content: string;
};

export type SeedPolicyDocument = {
  documentId: string;
  title: string;
  content: string;
};

export type SeedCompany = {
  key: string;
  name: string;
  defaultOrgId: string;
  documents: SeedPolicyDocument[];
  productDescriptions: Record<string, string>;
};

export class PolicyDocumentFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PolicyDocumentFormatError";
  }
}

// Splits a document into one passage per numbered rule. Blank lines are ignored;
// every other line must start with "1." or "1)" and have rule text after it.
// The returned line numbers are 1-based positions in the document, so a rule
// removed or inserted in a new version gets its own stable line for citations.
export function splitNumberedRules(content: string): PolicyRule[] {
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  const rules: PolicyRule[] = [];
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const match = /^\d+[.)]\s+(.+)$/.exec(trimmed);
    const text = match?.[1]?.trim();
    if (!text) {
      throw new PolicyDocumentFormatError(
        `Each rule must be on a numbered line such as "1. ...". Found: "${trimmed.slice(0, 80)}"`,
      );
    }
    rules.push({ line: rules.length + 1, content: text });
  }
  if (rules.length === 0) {
    throw new PolicyDocumentFormatError("The document has no numbered rules.");
  }
  return rules;
}

// One plain sentence per sample product, matching the product IDs used by the
// bootcamp's sample sales data. Existing product rows get these descriptions
// and embeddings per tenant during `npm run embed`; RLS hides rows without a
// tenant setting, so they cannot be filled in the migration itself.
export const SAMPLE_PRODUCT_DESCRIPTIONS: Record<string, string> = {
  "laptop-pro": "A high-performance laptop built for demanding business and design work.",
  "wireless-mouse": "A compact wireless mouse for everyday office use.",
  "laptop-bag": "A padded carrying bag that protects a laptop during travel.",
  "espresso-machine": "A countertop espresso machine for small offices and cafes.",
  "coffee-beans": "A 500 gram bag of roasted coffee beans for espresso and filter coffee.",
  keyboard: "A full-size keyboard for comfortable typing at a desk.",
  "mouse-pad": "A soft desk mat that gives a mouse a smooth surface.",
  "graphics-tablet": "A pressure-sensitive drawing tablet for digital design and illustration.",
  "vaccine-cooler": "A portable cold-storage cooler that keeps vaccines and medicines at a safe temperature.",
};

export const POLICY_COMPANIES: SeedCompany[] = [
  {
    key: "acme",
    name: "Acme Distributors",
    defaultOrgId: "acme-corp",
    documents: [
      {
        documentId: "discounts.md",
        title: "Discount policy",
        content: [
          "1. Standard discount: account managers may give at most 10% off list price to a new customer.",
          "2. Volume discount: orders of 500 units or more may receive up to 15% off with sales manager approval.",
          "3. Discount approval: any discount above 10% must be approved in writing by the finance director.",
        ].join("\n"),
      },
      {
        documentId: "returns.md",
        title: "Returns policy",
        content: [
          "1. Unopened goods may be returned within 30 days of delivery for a full refund.",
          "2. Opened goods may be returned within 14 days of delivery only if they are defective.",
          "3. Damaged or short shipments must be reported within 5 business days with photos.",
        ].join("\n"),
      },
      {
        documentId: "credit-terms.md",
        title: "Credit terms",
        content: [
          "1. New customers are offered net 30 credit terms after a credit check.",
          "2. Late payments incur a 1.5% monthly interest charge on the outstanding balance.",
          "3. Credit limits are reviewed every six months by the accounts team.",
        ].join("\n"),
      },
    ],
    productDescriptions: SAMPLE_PRODUCT_DESCRIPTIONS,
  },
  {
    key: "globex",
    name: "Globex Retail",
    defaultOrgId: "globex-corp",
    documents: [
      {
        documentId: "discounts.md",
        title: "Discount policy",
        content: [
          "1. Standard discount: account managers may give at most 15% off list price to a new customer.",
          "2. Volume discount: orders of 500 units or more may receive up to 20% off with sales manager approval.",
          "3. Discount approval: any discount above 15% must be approved in writing by the finance director.",
        ].join("\n"),
      },
      {
        documentId: "returns.md",
        title: "Returns policy",
        content: [
          "1. Unopened goods may be returned within 45 days of delivery for a full refund.",
          "2. Opened goods may be returned within 21 days of delivery only if they are defective.",
          "3. Damaged or short shipments must be reported within 3 business days with photos.",
        ].join("\n"),
      },
      {
        documentId: "credit-terms.md",
        title: "Credit terms",
        content: [
          "1. New customers are offered net 45 credit terms after a credit check.",
          "2. Late payments incur a 2% monthly interest charge on the outstanding balance.",
          "3. Credit limits are reviewed every twelve months by the accounts team.",
        ].join("\n"),
      },
    ],
    productDescriptions: SAMPLE_PRODUCT_DESCRIPTIONS,
  },
];
