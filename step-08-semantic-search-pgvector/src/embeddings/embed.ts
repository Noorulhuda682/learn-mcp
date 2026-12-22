// Embeddings for semantic search.
//
// Passages and questions must always be embedded with the SAME model (or the
// same deterministic test embedder): cosine distance only compares vectors in
// one model's coordinate space, even when two models happen to output the same
// number of dimensions. The production model is @cf/baai/bge-m3 on Workers AI
// (1,024 dimensions). Unit tests and CI select the deterministic test embedder
// with EMBEDDING_PROVIDER=test, so they need no network or Cloudflare login.

export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const EMBEDDING_DIMENSIONS = 1024;
export const TEST_EMBEDDING_MODEL = "test-deterministic-bge-m3-1024";

// Workers AI accepts batches; keep each request comfortably small.
const MAX_EMBED_BATCH_SIZE = 32;

export type EmbeddingProvider = "workers-ai" | "test";

// The part of the Worker environment the embedding helpers read. Env satisfies
// this after `wrangler types` regenerates it with the AI binding.
export type EmbeddingEnv = {
  AI?: Ai;
  EMBEDDING_PROVIDER?: string;
};

export type Embedder = {
  readonly provider: EmbeddingProvider;
  readonly model: string;
  embed(texts: string[]): Promise<number[][]>;
};

export class EmbeddingError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "EmbeddingError";
  }
}

export class EmbeddingDimensionError extends EmbeddingError {
  constructor(message: string) {
    super(message);
    this.name = "EmbeddingDimensionError";
  }
}

export class EmbeddingModelMismatchError extends EmbeddingError {
  readonly passageModel: string;
  readonly queryModel: string;

  constructor(passageModel: string, queryModel: string) {
    super(
      `Embeddings from different models cannot be compared: passages use "${passageModel}" ` +
        `but the query uses "${queryModel}". Embed both with the same model.`,
    );
    this.name = "EmbeddingModelMismatchError";
    this.passageModel = passageModel;
    this.queryModel = queryModel;
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// Checks one or more embedding vectors. Every vector must be an array of
// exactly 1,024 finite numbers; anything else fails loudly instead of storing a
// malformed or wrong-model vector in the database.
export function validateEmbeddingVectors(
  value: unknown,
  expectedCount?: number,
  model: string = EMBEDDING_MODEL,
): number[][] {
  if (!Array.isArray(value)) {
    throw new EmbeddingDimensionError(
      `Embedding model "${model}" did not return a list of vectors.`,
    );
  }
  if (expectedCount !== undefined && value.length !== expectedCount) {
    throw new EmbeddingDimensionError(
      `Embedding model "${model}" returned ${value.length} vector(s) for ${expectedCount} text(s).`,
    );
  }
  return value.map((candidate, vectorIndex) => {
    if (!Array.isArray(candidate)) {
      throw new EmbeddingDimensionError(
        `Embedding model "${model}" returned a non-vector value at index ${vectorIndex}.`,
      );
    }
    if (candidate.length !== EMBEDDING_DIMENSIONS) {
      throw new EmbeddingDimensionError(
        `Embedding model "${model}" returned ${candidate.length} dimension(s) at vector ${vectorIndex}; ` +
          `expected exactly ${EMBEDDING_DIMENSIONS} finite numbers.`,
      );
    }
    for (let i = 0; i < candidate.length; i++) {
      const number = candidate[i] as unknown;
      if (typeof number !== "number" || !Number.isFinite(number)) {
        throw new EmbeddingDimensionError(
          `Embedding model "${model}" returned a non-finite value at vector ${vectorIndex}, ` +
            `index ${i}; expected ${EMBEDDING_DIMENSIONS} finite numbers.`,
        );
      }
    }
    return (candidate as number[]).slice();
  });
}

export function assertSameEmbeddingModel(passageModel: string, queryModel: string): void {
  if (passageModel !== queryModel) {
    throw new EmbeddingModelMismatchError(passageModel, queryModel);
  }
}

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function extractAiEmbeddingData(output: unknown): unknown {
  if (!output || typeof output !== "object" || !("data" in output)) {
    throw new EmbeddingDimensionError(
      `Workers AI model "${EMBEDDING_MODEL}" returned no embedding data.`,
    );
  }
  return (output as { data?: unknown }).data;
}

// Calls the Workers AI binding's @cf/baai/bge-m3 model and validates every
// returned vector. Batching preserves input order.
export async function embedWithWorkersAi(
  ai: Ai | undefined,
  texts: string[],
): Promise<number[][]> {
  if (!ai || typeof ai.run !== "function") {
    throw new EmbeddingError(
      "The Workers AI binding (AI) is missing. Add the ai binding in wrangler.jsonc, " +
        "or set EMBEDDING_PROVIDER=test for offline tests.",
    );
  }
  if (texts.length === 0) return [];

  const vectors: number[][] = [];
  for (const batch of chunk(texts, MAX_EMBED_BATCH_SIZE)) {
    let output: unknown;
    try {
      output = await ai.run(EMBEDDING_MODEL, { text: batch });
    } catch (err) {
      throw new EmbeddingError(
        `Workers AI embedding request failed: ${errorMessage(err)}`,
        { cause: err },
      );
    }
    vectors.push(
      ...validateEmbeddingVectors(extractAiEmbeddingData(output), batch.length, EMBEDDING_MODEL),
    );
  }
  return vectors;
}

// A small, deterministic, dependency-free feature-hashing embedder for tests
// and offline CI. It is not a language model: it hashes normalized word tokens
// (and adjacent word pairs) into 1,024 buckets and L2-normalizes the vector.
// The same text always produces the same vector in Workers and in Node.

function fnv1a(text: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "can", "do", "does", "for",
  "from", "how", "i", "if", "in", "is", "it", "may", "of", "on", "or", "our",
  "that", "the", "this", "to", "was", "we", "what", "when", "where", "which",
  "who", "will", "with", "you", "your",
]);

function stemToken(token: string): string {
  if (token.length > 4 && token.endsWith("ies")) return `${token.slice(0, -3)}y`;
  if (token.length > 4 && token.endsWith("es") && !token.endsWith("ses")) {
    return token.slice(0, -2);
  }
  if (token.length > 3 && token.endsWith("s") && !token.endsWith("ss")) {
    return token.slice(0, -1);
  }
  return token;
}

function tokenizeForTestEmbedder(text: string): string[] {
  const words = (text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .map(stemToken)
    .filter((word) => !STOP_WORDS.has(word));
  return words;
}

function deterministicTestVector(text: string): number[] {
  const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  let tokens = tokenizeForTestEmbedder(text);
  if (tokens.length === 0 && text.trim().length > 0) {
    tokens = [text.normalize("NFKC").trim().toLowerCase()];
  }
  if (tokens.length === 0) return vector;

  const features = new Map<string, number>();
  const addFeature = (feature: string, weight: number) => {
    features.set(feature, (features.get(feature) ?? 0) + weight);
  };
  for (const token of tokens) addFeature(token, 1);
  for (let i = 0; i + 1 < tokens.length; i++) {
    addFeature(`${tokens[i]} ${tokens[i + 1]}`, 0.5);
  }

  for (const [feature, weight] of features) {
    const h1 = fnv1a(feature, 0x811c9dc5);
    const h2 = fnv1a(feature, 0x9e3779b9);
    vector[h1 % EMBEDDING_DIMENSIONS] += weight;
    vector[h2 % EMBEDDING_DIMENSIONS] += weight * 0.5;
  }

  let normSquared = 0;
  for (const value of vector) normSquared += value * value;
  if (normSquared > 0) {
    const norm = Math.sqrt(normSquared);
    for (let i = 0; i < vector.length; i++) vector[i] = vector[i]! / norm;
  }
  return vector;
}

export function createTestEmbedder(): Embedder {
  return {
    provider: "test",
    model: TEST_EMBEDDING_MODEL,
    async embed(texts: string[]): Promise<number[][]> {
      return texts.map((text) => deterministicTestVector(text));
    },
  };
}

// The model the environment selects, before creating an embedder. Writing a
// passage and searching for it later both call createEmbedder(env), and this
// helper lets the write path assert that the active embedder's model is the
// one the environment expects, so two vector spaces cannot be mixed.
export function expectedEmbeddingModel(env: EmbeddingEnv): string {
  const raw = (env.EMBEDDING_PROVIDER ?? "").trim().toLowerCase().replace(/_/g, "-");
  return raw === "test" ? TEST_EMBEDDING_MODEL : EMBEDDING_MODEL;
}

// Picks the one active embedder for this environment. Production (no
// EMBEDDING_PROVIDER, or "workers-ai") uses the Worker's AI binding; tests set
// EMBEDDING_PROVIDER=test so no network or Cloudflare login is needed.
export function createEmbedder(env: EmbeddingEnv): Embedder {
  const raw = (env.EMBEDDING_PROVIDER ?? "").trim().toLowerCase().replace(/_/g, "-");
  if (raw === "test") return createTestEmbedder();
  if (raw === "" || raw === "workers-ai") {
    if (!env.AI) {
      throw new EmbeddingError(
        `The Workers AI binding (AI) is missing, so "${EMBEDDING_MODEL}" cannot be called. ` +
          "Add the ai binding in wrangler.jsonc, or set EMBEDDING_PROVIDER=test for offline tests.",
      );
    }
    const ai = env.AI;
    return {
      provider: "workers-ai",
      model: EMBEDDING_MODEL,
      embed: (texts) => embedWithWorkersAi(ai, texts),
    };
  }
  throw new EmbeddingError(
    `Unknown EMBEDDING_PROVIDER "${raw}". Use "workers-ai" (the default) or "test".`,
  );
}

export async function embedTexts(env: EmbeddingEnv, texts: string[]): Promise<number[][]> {
  return createEmbedder(env).embed(texts);
}

export async function embedText(env: EmbeddingEnv, text: string): Promise<number[]> {
  const vectors = await embedTexts(env, [text]);
  const vector = vectors[0];
  if (!vector) {
    throw new EmbeddingDimensionError("The embedding provider returned no vector for the input text.");
  }
  return vector;
}
