import type { EmbeddingBackend } from './backend.ts';
import {
  formatEmbeddingInput,
  l2Normalize,
  truncateAndNormalize,
  type EmbeddingModelSpec,
} from './model-catalog.ts';

export interface HttpOpenAiEmbeddingBackendOptions {
  model: EmbeddingModelSpec;
  baseUrl: string;
  modelName: string;
  dims?: number;
  apiKeyEnv?: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  batchSize?: number;
}

export function resolveEmbeddingsEndpoint(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (clean.endsWith('/embeddings')) return clean;
  if (clean.endsWith('/v1')) return `${clean}/embeddings`;
  return `${clean}/v1/embeddings`;
}

/**
 * OpenAI-compatible HTTP embeddings backend (Ollama, vLLM, HuggingFace TEI,
 * LM Studio, or any private `/v1/embeddings` endpoint).
 */
export class HttpOpenAiEmbeddingBackend implements EmbeddingBackend {
  readonly id = 'http-openai' as const;
  readonly device = 'cpu' as const;
  readonly model: EmbeddingModelSpec;
  readonly dims: number;

  private readonly endpoint: string;
  private readonly modelName: string;
  private readonly apiKeyEnv?: string;
  private readonly env: Record<string, string | undefined>;
  private readonly fetchImpl: typeof fetch;
  private readonly batchSize: number;

  constructor(options: HttpOpenAiEmbeddingBackendOptions) {
    this.model = options.model;
    this.dims = options.dims ?? options.model.defaultDims;
    this.endpoint = resolveEmbeddingsEndpoint(options.baseUrl);
    this.modelName = options.modelName.trim();
    this.apiKeyEnv = options.apiKeyEnv?.trim() || undefined;
    this.env = options.env ?? process.env;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.batchSize = Math.max(1, options.batchSize ?? 32);
  }

  async load(): Promise<void> {
    // Stateless HTTP endpoint — verified during probe or first embedBatch call.
  }

  async embedBatch(
    texts: string[],
    kind: 'query' | 'document',
    options: { yieldPoint?: () => Promise<void>; signal?: AbortSignal } = {},
  ): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    const results: Float32Array[] = [];

    for (let start = 0; start < texts.length; start += this.batchSize) {
      if (options.signal?.aborted) {
        throw new Error('Embedding request aborted.');
      }
      const slice = texts
        .slice(start, start + this.batchSize)
        .map((t) => formatEmbeddingInput(this.model, t, kind));

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (this.apiKeyEnv) {
        const key = this.env[this.apiKeyEnv];
        if (key) {
          headers.Authorization = `Bearer ${key}`;
        }
      }

      const res = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: this.modelName,
          input: slice,
        }),
        signal: options.signal,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(
          `HTTP embeddings endpoint returned ${res.status}: ${errText.slice(0, 200) || res.statusText}`,
        );
      }

      const json = (await res.json()) as {
        data?: Array<{ embedding?: number[]; index?: number }>;
      };
      if (!Array.isArray(json?.data) || json.data.length !== slice.length) {
        throw new Error(
          `Invalid embeddings response from ${this.endpoint}: expected ${slice.length} vectors.`,
        );
      }

      const ordered = [...json.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
      for (const entry of ordered) {
        if (!Array.isArray(entry.embedding) || entry.embedding.length === 0) {
          throw new Error('Invalid embeddings response: empty vector.');
        }
        const raw = new Float32Array(entry.embedding.length);
        for (let i = 0; i < entry.embedding.length; i += 1) {
          const v = entry.embedding[i];
          if (!Number.isFinite(v)) {
            throw new Error('Invalid embeddings response: non-finite vector value.');
          }
          raw[i] = v;
        }
        const finalVec =
          this.dims > 0 && raw.length > this.dims
            ? truncateAndNormalize(raw, this.dims)
            : l2Normalize(raw);
        results.push(finalVec);
      }

      if (options.yieldPoint) {
        await options.yieldPoint();
      }
    }

    return results;
  }

  async unload(): Promise<void> {
    // Nothing to dispose for stateless HTTP client.
  }
}
