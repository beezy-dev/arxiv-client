import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ByomModelInput,
  ByomProbeResult,
  ByomSourceConfig,
} from '../types.ts';
import type { EmbeddingBackend } from './backend.ts';
import {
  BUILTIN_EMBEDDING_MODELS,
  type EmbeddingModelSpec,
} from './model-catalog.ts';
import { DEFAULT_PROBE_TEXT } from './vector-store.ts';

const SLUG_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const BUILTIN_SLUGS = new Set(BUILTIN_EMBEDDING_MODELS.map((m) => m.slug));

export interface ByomRegistryOptions {
  cacheDir: string;
  globalModelsPath?: string;
}

export function validateByomInput(input: ByomModelInput): void {
  if (!input || typeof input !== 'object') {
    throw new Error('Invalid custom model payload.');
  }
  const slug = typeof input.slug === 'string' ? input.slug.trim().toLowerCase() : '';
  if (!SLUG_RE.test(slug)) {
    throw new Error(
      'Invalid model slug: use 2-64 lowercase letters, digits, dots, underscores, or hyphens.',
    );
  }
  if (BUILTIN_SLUGS.has(slug)) {
    throw new Error(`Invalid model slug: '${slug}' conflicts with a built-in model.`);
  }
  if (typeof input.name !== 'string' || !input.name.trim()) {
    throw new Error('Invalid model name: name is required.');
  }
  const source = input.source;
  if (!source || typeof source !== 'object') {
    throw new Error('Invalid model source configuration.');
  }
  if (source.kind === 'local-onnx') {
    if (!source.modelDir?.trim()) {
      throw new Error('Invalid local-onnx source: modelDir is required.');
    }
    const dir = path.resolve(source.modelDir.trim());
    if (!existsSync(dir) || !statSync(dir).isDirectory()) {
      throw new Error(`Invalid local-onnx source: directory not found at ${dir}`);
    }
    const tokFile = path.join(dir, source.tokenizerFile?.trim() || 'tokenizer.json');
    if (!existsSync(tokFile)) {
      throw new Error(`Invalid local-onnx source: tokenizer.json not found in ${dir}`);
    }
  } else if (source.kind === 'local-gguf') {
    if (!source.ggufPath?.trim()) {
      throw new Error('Invalid local-gguf source: ggufPath is required.');
    }
    const file = path.resolve(source.ggufPath.trim());
    if (!existsSync(file) || !statSync(file).isFile()) {
      throw new Error(`Invalid local-gguf source: GGUF file not found at ${file}`);
    }
  } else if (source.kind === 'http-openai') {
    if (!source.baseUrl?.trim()) {
      throw new Error('Invalid http-openai source: baseUrl is required.');
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(source.baseUrl.trim());
    } catch {
      throw new Error('Invalid http-openai source: baseUrl must be a valid URL.');
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error('Invalid http-openai source: baseUrl must use http:// or https://.');
    }
    if (!source.modelName?.trim()) {
      throw new Error('Invalid http-openai source: modelName is required.');
    }
  } else {
    throw new Error('Invalid model source kind.');
  }
}

export function normalizeByomSpec(
  input: ByomModelInput,
  detectedDims?: number,
): EmbeddingModelSpec {
  const slug = input.slug.trim().toLowerCase();
  const nativeDims =
    detectedDims && detectedDims > 0
      ? detectedDims
      : input.nativeDims && input.nativeDims > 0
        ? Math.floor(input.nativeDims)
        : 512;
  const defaultDims =
    input.defaultDims && input.defaultDims > 0 && input.defaultDims <= nativeDims
      ? Math.floor(input.defaultDims)
      : nativeDims;
  const supportedDims =
    Array.isArray(input.supportedDims) && input.supportedDims.length > 0
      ? Array.from(
          new Set(
            input.supportedDims
              .map((d) => Math.floor(d))
              .filter((d) => d > 0 && d <= nativeDims)
              .concat(defaultDims),
          ),
        ).sort((a, b) => a - b)
      : Array.from(new Set([defaultDims, nativeDims])).sort((a, b) => a - b);

  const source: ByomSourceConfig =
    input.source.kind === 'local-onnx'
      ? {
          kind: 'local-onnx',
          modelDir: path.resolve(input.source.modelDir.trim()),
          ...(input.source.modelFile?.trim()
            ? { modelFile: input.source.modelFile.trim() }
            : {}),
          ...(input.source.tokenizerFile?.trim()
            ? { tokenizerFile: input.source.tokenizerFile.trim() }
            : {}),
        }
      : input.source.kind === 'local-gguf'
        ? {
            kind: 'local-gguf',
            ggufPath: path.resolve(input.source.ggufPath.trim()),
          }
        : {
            kind: 'http-openai',
            baseUrl: input.source.baseUrl.trim().replace(/\/+$/, ''),
            modelName: input.source.modelName.trim(),
            ...(input.source.apiKeyEnv?.trim()
              ? { apiKeyEnv: input.source.apiKeyEnv.trim() }
              : {}),
          };

  return {
    slug,
    name: input.name.trim(),
    family: 'custom',
    description:
      input.description?.trim() ||
      (source.kind === 'http-openai'
        ? `Custom OpenAI-compatible endpoint (${source.modelName} @ ${source.baseUrl})`
        : source.kind === 'local-gguf'
          ? `Custom local GGUF model (${path.basename(source.ggufPath)})`
          : `Custom local ONNX model (${source.modelDir})`),
    license: 'Custom',
    requiresLicenseAck: false,
    licenseNote: 'User-registered Bring Your Own Model (BYOM).',
    nativeDims,
    defaultDims,
    supportedDims,
    maxTokens: input.maxTokens && input.maxTokens > 0 ? Math.floor(input.maxTokens) : 8192,
    pooling: input.pooling ?? 'mean',
    modality: 'text',
    queryPrefix: input.queryPrefix ?? '',
    documentPrefix: input.documentPrefix ?? '',
    isCustom: true,
    byomSource: source,
    artifacts: [
      {
        format: source.kind === 'local-gguf' ? 'gguf' : 'onnx',
        totalSizeBytes: 0,
        files: [],
      },
    ],
  };
}

/**
 * Runs an automated validation probe on a candidate BYOM backend:
 * verifies non-empty vector, finite numbers, and unit L2 normalization.
 */
export async function probeEmbeddingBackend(
  backend: EmbeddingBackend,
  signal?: AbortSignal,
): Promise<{ result: ByomProbeResult; probeVector: Float32Array | null }> {
  const start = Date.now();
  try {
    await backend.load(signal);
    const [vec] = await backend.embedBatch([DEFAULT_PROBE_TEXT], 'document', {
      signal,
    });
    const latencyMs = Date.now() - start;
    if (!vec || vec.length === 0) {
      return {
        result: {
          ok: false,
          detectedDims: 0,
          l2Norm: 0,
          latencyMs,
          error: 'Probe returned an empty embedding vector.',
        },
        probeVector: null,
      };
    }
    let sumSq = 0;
    for (let i = 0; i < vec.length; i += 1) {
      if (!Number.isFinite(vec[i])) {
        return {
          result: {
            ok: false,
            detectedDims: vec.length,
            l2Norm: Number.NaN,
            latencyMs,
            error: 'Probe vector contains non-finite values (NaN/Infinity).',
          },
          probeVector: null,
        };
      }
      sumSq += vec[i] * vec[i];
    }
    const l2Norm = Math.sqrt(sumSq);
    if (!Number.isFinite(l2Norm) || Math.abs(l2Norm - 1) > 0.05) {
      return {
        result: {
          ok: false,
          detectedDims: vec.length,
          l2Norm,
          latencyMs,
          error: `Probe vector failed L2 normalization check (norm=${l2Norm.toFixed(4)}).`,
        },
        probeVector: null,
      };
    }
    return {
      result: {
        ok: true,
        detectedDims: vec.length,
        l2Norm: Number(l2Norm.toFixed(4)),
        latencyMs,
      },
      probeVector: vec,
    };
  } catch (err) {
    return {
      result: {
        ok: false,
        detectedDims: 0,
        l2Norm: 0,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      },
      probeVector: null,
    };
  }
}

export class ByomRegistry {
  readonly filePath: string;
  readonly globalFilePath: string;
  private readonly models = new Map<string, EmbeddingModelSpec>();

  constructor(options: ByomRegistryOptions) {
    this.filePath = path.join(options.cacheDir, 'models.json');
    this.globalFilePath =
      options.globalModelsPath ??
      path.join(os.homedir(), '.talamasca-library', 'models.json');
    this.reload();
  }

  reload(): void {
    this.models.clear();
    for (const candidate of [this.globalFilePath, this.filePath]) {
      if (!existsSync(candidate)) continue;
      try {
        const raw = JSON.parse(readFileSync(candidate, 'utf8')) as
          | { models?: EmbeddingModelSpec[] }
          | EmbeddingModelSpec[];
        const list = Array.isArray(raw) ? raw : Array.isArray(raw?.models) ? raw.models : [];
        for (const item of list) {
          if (
            item &&
            typeof item.slug === 'string' &&
            SLUG_RE.test(item.slug) &&
            !BUILTIN_SLUGS.has(item.slug) &&
            item.byomSource
          ) {
            this.models.set(item.slug, { ...item, isCustom: true, family: 'custom' });
          }
        }
      } catch {
        // ignore unreadable models.json
      }
    }
  }

  list(): EmbeddingModelSpec[] {
    return Array.from(this.models.values());
  }

  get(slug: string): EmbeddingModelSpec | undefined {
    return this.models.get(slug);
  }

  upsert(spec: EmbeddingModelSpec): EmbeddingModelSpec {
    const normalized: EmbeddingModelSpec = {
      ...spec,
      isCustom: true,
      family: 'custom',
    };
    this.models.set(normalized.slug, normalized);
    this.persist();
    return normalized;
  }

  remove(slug: string): boolean {
    const existed = this.models.delete(slug);
    if (existed) {
      this.persist();
    }
    return existed;
  }

  private persist(): void {
    mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(
      tmp,
      JSON.stringify({ models: Array.from(this.models.values()) }, null, 2),
      'utf8',
    );
    renameSync(tmp, this.filePath);
  }
}
