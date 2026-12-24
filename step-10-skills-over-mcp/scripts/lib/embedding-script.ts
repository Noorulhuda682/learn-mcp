// Shared helpers for the Node scripts that embed or evaluate retrieval.
//
// The scripts run with Node's native TypeScript stripping, outside the Workers
// runtime, so the Worker's AI binding is not available. Real Workers AI runs
// call the REST endpoint with WORKERS_AI_API_TOKEN and WORKERS_AI_ACCOUNT_ID
// read from the git-ignored .env.workers-ai file (or the shell). They never
// read CLOUDFLARE_API_TOKEN, which Wrangler uses for deploys.

import fs from "node:fs";
import process from "node:process";
import {
  EMBEDDING_MODEL,
  TEST_EMBEDDING_MODEL,
  EmbeddingError,
  validateEmbeddingVectors,
  type Embedder,
} from "../../src/embeddings/embed.ts";

export const PROVIDER_MODELS = {
  "workers-ai": EMBEDDING_MODEL,
  test: TEST_EMBEDDING_MODEL,
} as const;

export type Provider = keyof typeof PROVIDER_MODELS;

export type ScriptEnv = Record<string, string | undefined>;

const MAX_BATCH_SIZE = 32;

export function parseEnvFile(text: string, envFilePath: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [index, rawLine] of text.split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const withoutExport = line.startsWith("export ") ? line.slice(7).trim() : line;
    const equals = withoutExport.indexOf("=");
    if (equals <= 0) {
      throw new Error(`Invalid line ${index + 1} in ${envFilePath}: expected KEY=VALUE.`);
    }
    const key = withoutExport.slice(0, equals).trim();
    let value = withoutExport.slice(equals + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

// Shell variables win over values in the git-ignored env file.
export function loadMergedEnv(envFilePath: string): ScriptEnv {
  const fromFile = fs.existsSync(envFilePath)
    ? parseEnvFile(fs.readFileSync(envFilePath, "utf8"), envFilePath)
    : {};
  const merged: ScriptEnv = { ...fromFile };
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) merged[key] = value;
  }
  return merged;
}

export function providerFromEnv(env: ScriptEnv): Provider {
  const raw = (env.EMBEDDING_PROVIDER ?? "workers-ai").trim().toLowerCase().replace(/_/g, "-");
  if (raw === "" || raw === "workers-ai") return "workers-ai";
  if (raw === "test") return "test";
  throw new Error(`Unknown EMBEDDING_PROVIDER "${raw}". Use "workers-ai" (default) or "test".`);
}

export function isTruthy(value: string | undefined): boolean {
  return ["1", "true", "yes", "on"].includes((value ?? "").trim().toLowerCase());
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function cloudflareErrorMessage(body: unknown, fallback: string): string {
  if (isRecord(body) && Array.isArray(body.errors)) {
    const messages = body.errors
      .map((error) => (isRecord(error) && typeof error.message === "string" ? error.message : ""))
      .filter(Boolean);
    if (messages.length > 0) return messages.join("; ");
  }
  return fallback;
}

export function requireWorkersAiCredentials(
  env: ScriptEnv,
  envFilePath: string,
  offlineHint: string,
): { token: string; accountId: string } {
  const token = (env.WORKERS_AI_API_TOKEN ?? "").trim();
  const accountId = (env.WORKERS_AI_ACCOUNT_ID ?? "").trim();
  const missing: string[] = [];
  if (!token) missing.push("WORKERS_AI_API_TOKEN");
  if (!accountId) missing.push("WORKERS_AI_ACCOUNT_ID");
  if (missing.length === 0) return { token, accountId };

  const cloudflareWarning = env.CLOUDFLARE_API_TOKEN
    ? " CLOUDFLARE_API_TOKEN is deliberately ignored because Wrangler uses it for deploys."
    : "";
  throw new Error(
    `Missing ${missing.join(" and ")} for the real Workers AI embedder. ` +
      `Put WORKERS_AI_API_TOKEN and WORKERS_AI_ACCOUNT_ID in the git-ignored file ${envFilePath} ` +
      `(or export them in your shell). Never put the Workers AI token in CLOUDFLARE_API_TOKEN.${cloudflareWarning} ` +
      `${offlineHint} Or use EMBEDDING_PROVIDER=test for the deterministic local test embedder.`,
  );
}

export function requireDatabaseUrl(env: ScriptEnv, scriptName: string): string {
  const url = (env.DATABASE_URL ?? env.TEST_DATABASE_URL ?? "").trim();
  if (!url) {
    throw new Error(
      `Set DATABASE_URL (or TEST_DATABASE_URL locally) to the tenant database connection string, then run ${scriptName} again.`,
    );
  }
  return url;
}

export function createWorkersAiRestEmbedder(token: string, accountId: string): Embedder {
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${EMBEDDING_MODEL}`;
  return {
    provider: "workers-ai",
    model: EMBEDDING_MODEL,
    async embed(texts: string[]): Promise<number[][]> {
      if (texts.length === 0) return [];
      const vectors: number[][] = [];
      for (let i = 0; i < texts.length; i += MAX_BATCH_SIZE) {
        const batch = texts.slice(i, i + MAX_BATCH_SIZE);
        let response: Response;
        try {
          response = await fetch(endpoint, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ text: batch }),
          });
        } catch (err) {
          throw new EmbeddingError(`Could not reach Workers AI: ${errorMessage(err)}`, {
            cause: err,
          });
        }
        const raw = await response.text();
        let body: unknown;
        try {
          body = JSON.parse(raw);
        } catch {
          throw new EmbeddingError(
            `Workers AI returned non-JSON (${response.status}): ${raw.slice(0, 200)}`,
          );
        }
        if (!response.ok) {
          throw new EmbeddingError(
            `Workers AI request failed (${response.status}): ${cloudflareErrorMessage(body, raw.slice(0, 300))}`,
          );
        }
        const result = isRecord(body) && "result" in body ? body.result : body;
        const data = isRecord(result) ? result.data : undefined;
        vectors.push(...validateEmbeddingVectors(data, batch.length, EMBEDDING_MODEL));
      }
      return vectors;
    },
  };
}
