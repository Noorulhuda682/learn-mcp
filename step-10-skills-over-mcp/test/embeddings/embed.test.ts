import { describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
  TEST_EMBEDDING_MODEL,
  EmbeddingDimensionError,
  EmbeddingModelMismatchError,
  assertSameEmbeddingModel,
  createEmbedder,
  createTestEmbedder,
  embedTexts,
  validateEmbeddingVectors,
  type EmbeddingEnv,
} from "../../src/embeddings/embed";

function fakeVector(seed = 1): number[] {
  return Array.from({ length: EMBEDDING_DIMENSIONS }, (_, index) => (seed + index) / 10000);
}

function fakeAiReturning(data: unknown): Ai {
  return {
    async run() {
      return { data };
    },
  } as unknown as Ai;
}

describe("embedding dimensions guard", () => {
  it("calls @cf/baai/bge-m3 through the AI binding and returns 1,024-number vectors", async () => {
    let seenModel: unknown;
    let seenInputs: unknown;
    const ai = {
      async run(model: string, inputs: { text: string[] }) {
        seenModel = model;
        seenInputs = inputs;
        return { data: inputs.text.map((_, index) => fakeVector(index + 1)) };
      },
    } as unknown as Ai;

    const vectors = await createEmbedder({ AI: ai }).embed(["first text", "second text"]);
    expect(seenModel).toBe(EMBEDDING_MODEL);
    expect(seenInputs).toEqual({ text: ["first text", "second text"] });
    expect(vectors).toHaveLength(2);
    for (const vector of vectors) {
      expect(vector).toHaveLength(EMBEDDING_DIMENSIONS);
      expect(vector.every((value) => Number.isFinite(value))).toBe(true);
    }
  });

  it("fails loudly when a vector has the wrong number of dimensions", async () => {
    const embedder = createEmbedder({ AI: fakeAiReturning([[1, 2, 3]]) });
    await expect(embedder.embed(["hello"])).rejects.toThrow(EmbeddingDimensionError);
    await expect(embedder.embed(["hello"])).rejects.toThrow(/expected exactly 1024/);
  });

  it("fails loudly when a returned vector contains NaN or Infinity", async () => {
    const withNaN = fakeVector();
    withNaN[17] = Number.NaN;
    await expect(createEmbedder({ AI: fakeAiReturning([withNaN]) }).embed(["x"])).rejects.toThrow(
      /non-finite/,
    );
    const withInfinity = fakeVector();
    withInfinity[0] = Number.POSITIVE_INFINITY;
    await expect(
      createEmbedder({ AI: fakeAiReturning([withInfinity]) }).embed(["x"]),
    ).rejects.toThrow(EmbeddingDimensionError);
  });

  it("fails loudly on the wrong vector count, missing data, or a missing AI binding", async () => {
    await expect(
      createEmbedder({ AI: fakeAiReturning([fakeVector()]) }).embed(["one", "two"]),
    ).rejects.toThrow(/returned 1 vector\(s\) for 2 text\(s\)/);
    await expect(createEmbedder({ AI: fakeAiReturning(undefined) }).embed(["one"])).rejects.toThrow(
      /did not return a list of vectors/,
    );
    const missingData = { async run() { return {}; } } as unknown as Ai;
    await expect(createEmbedder({ AI: missingData }).embed(["one"])).rejects.toThrow(
      /no embedding data/,
    );
    expect(() => createEmbedder({})).toThrow(/Workers AI binding \(AI\) is missing/);
    expect(() => validateEmbeddingVectors("not a list")).toThrow(EmbeddingDimensionError);
  });
});

describe("deterministic test embedder", () => {
  it("produces identical, finite, normalized 1,024-dimension vectors without network", async () => {
    const embedder = createEmbedder({ EMBEDDING_PROVIDER: "test" });
    expect(embedder.provider).toBe("test");
    expect(embedder.model).toBe(TEST_EMBEDDING_MODEL);

    const [first, second, other] = await embedder.embed([
      "Standard discount for a new customer",
      "Standard discount for a new customer",
      "Cold storage for vaccines and medicines",
    ]);
    expect(first).toEqual(second);
    expect(first).not.toEqual(other);
    expect(first).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(first!.every((value) => Number.isFinite(value))).toBe(true);
    const norm = Math.sqrt(first!.reduce((sum, value) => sum + value * value, 0));
    expect(norm).toBeCloseTo(1, 10);
  });

  it("ranks a matching policy topic above an unrelated one", async () => {
    const embedder = createTestEmbedder();
    const [passage, different, query] = await embedder.embed([
      "account managers may give at most 10% off list price to a new customer",
      "a portable cold storage cooler keeps vaccines at a safe temperature",
      "Can I give a 15% discount to a new customer?",
    ]);
    const dot = (a: number[], b: number[]) => a.reduce((sum, value, i) => sum + value * b[i]!, 0);
    expect(dot(query!, passage!)).toBeGreaterThan(dot(query!, different!));
    expect(dot(passage!, passage!)).toBeCloseTo(1, 10);
  });

  it("is the active embedder in the test runtime and rejects unknown providers", async () => {
    const testEnv = env as unknown as EmbeddingEnv;
    expect(testEnv.EMBEDDING_PROVIDER).toBe("test");
    const vectors = await embedTexts(env, ["hello from the test embedder"]);
    expect(vectors).toHaveLength(1);
    expect(vectors[0]).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(() => createEmbedder({ EMBEDDING_PROVIDER: "other" })).toThrow(
      /Unknown EMBEDDING_PROVIDER/,
    );
  });
});

describe("same-model consistency check", () => {
  it("accepts one model on both sides and rejects mixing models, even with equal dimensions", () => {
    expect(() => assertSameEmbeddingModel(EMBEDDING_MODEL, EMBEDDING_MODEL)).not.toThrow();
    expect(() => assertSameEmbeddingModel(TEST_EMBEDDING_MODEL, TEST_EMBEDDING_MODEL)).not.toThrow();

    const real = createEmbedder({ AI: fakeAiReturning([fakeVector()]) });
    const testEmbedder = createTestEmbedder();
    expect(real.model).toBe(EMBEDDING_MODEL);
    expect(testEmbedder.model).toBe(TEST_EMBEDDING_MODEL);
    expect(() => assertSameEmbeddingModel(testEmbedder.model, real.model)).toThrow(
      EmbeddingModelMismatchError,
    );
    expect(() => assertSameEmbeddingModel(testEmbedder.model, real.model)).toThrow(
      /Embed both with the same model/,
    );
  });
});
