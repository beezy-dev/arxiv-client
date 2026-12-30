import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { ComputeDevice, EmbeddingBackend } from './backend.ts';
import {
  formatEmbeddingInput,
  truncateAndNormalize,
  type EmbeddingModelSpec,
  type PoolingMode,
} from './model-catalog.ts';
import { Tokenizer } from './tokenizer.ts';

export interface OrtTensorLike {
  data: Float32Array | BigInt64Array | Int32Array | number[];
  dims: readonly number[];
}

export interface OrtSessionLike {
  inputNames: readonly string[];
  outputNames: readonly string[];
  run(feeds: Record<string, OrtTensorLike>): Promise<Record<string, OrtTensorLike>>;
  release?: () => Promise<void>;
}

export interface OrtModuleLike {
  Tensor: new (
    type: string,
    data: Float32Array | BigInt64Array,
    dims: number[],
  ) => OrtTensorLike;
  InferenceSession: {
    create(
      modelPath: string,
      options?: { executionProviders?: string[]; graphOptimizationLevel?: string },
    ): Promise<OrtSessionLike>;
  };
}

export function resolveOrtExecutionProviders(device: ComputeDevice): string[] {
  if (device === 'cuda') return ['cuda', 'cpu'];
  if (device === 'coreml') return ['coreml', 'cpu'];
  return ['cpu'];
}

export function poolHiddenStates(
  data: ArrayLike<number | bigint>,
  batchSize: number,
  seqLen: number,
  hiddenSize: number,
  attentionMask: BigInt64Array,
  pooling: PoolingMode,
): Float32Array[] {
  const results: Float32Array[] = [];

  for (let b = 0; b < batchSize; b += 1) {
    const vec = new Float32Array(hiddenSize);
    const maskBase = b * seqLen;
    const dataBase = b * seqLen * hiddenSize;

    if (pooling === 'cls') {
      for (let h = 0; h < hiddenSize; h += 1) {
        vec[h] = Number(data[dataBase + h]);
      }
    } else if (pooling === 'last_token') {
      let lastIdx = 0;
      for (let t = seqLen - 1; t >= 0; t -= 1) {
        if (attentionMask[maskBase + t] > 0n) {
          lastIdx = t;
          break;
        }
      }
      const tokenBase = dataBase + lastIdx * hiddenSize;
      for (let h = 0; h < hiddenSize; h += 1) {
        vec[h] = Number(data[tokenBase + h]);
      }
    } else {
      let count = 0;
      for (let t = 0; t < seqLen; t += 1) {
        if (attentionMask[maskBase + t] === 0n) continue;
        const tokenBase = dataBase + t * hiddenSize;
        for (let h = 0; h < hiddenSize; h += 1) {
          vec[h] += Number(data[tokenBase + h]);
        }
        count += 1;
      }
      if (count > 0) {
        const inv = 1 / count;
        for (let h = 0; h < hiddenSize; h += 1) {
          vec[h] *= inv;
        }
      }
    }

    results.push(vec);
  }

  return results;
}

export interface OnnxEmbeddingBackendOptions {
  model: EmbeddingModelSpec;
  modelDir: string;
  device: ComputeDevice;
  dims?: number;
  batchSize?: number;
  maxTokens?: number;
  cacheDir?: string;
  ortModule?: OrtModuleLike;
  tokenizer?: Tokenizer;
}

export class OnnxEmbeddingBackend implements EmbeddingBackend {
  readonly id = 'onnx' as const;
  readonly device: ComputeDevice;
  readonly model: EmbeddingModelSpec;
  readonly dims: number;
  private readonly modelDir: string;
  private readonly batchSize: number;
  private readonly maxTokens: number;
  private readonly cacheDir?: string;
  private readonly injectedOrt?: OrtModuleLike;
  private readonly injectedTokenizer?: Tokenizer;

  private session: OrtSessionLike | null = null;
  private ort: OrtModuleLike | null = null;
  private tokenizer: Tokenizer | null = null;

  constructor(options: OnnxEmbeddingBackendOptions) {
    this.model = options.model;
    this.modelDir = options.modelDir;
    this.device = options.device;
    this.dims = options.dims ?? options.model.defaultDims;
    this.batchSize = Math.max(1, options.batchSize ?? 16);
    this.maxTokens = Math.min(options.maxTokens ?? 512, options.model.maxTokens);
    this.cacheDir = options.cacheDir;
    this.injectedOrt = options.ortModule;
    this.injectedTokenizer = options.tokenizer;
  }

  private loadOrtModule(): OrtModuleLike {
    if (this.injectedOrt) return this.injectedOrt;
    const req = createRequire(import.meta.url);
    const pkgName = ['onnxruntime', 'node'].join('-');
    try {
      return req(pkgName) as OrtModuleLike;
    } catch {
      if (this.cacheDir) {
        const sidecar = path.join(this.cacheDir, 'runtimes', 'onnx', 'node_modules', pkgName);
        if (existsSync(sidecar)) {
          return req(sidecar) as OrtModuleLike;
        }
      }
      throw new Error(
        'ONNX Runtime (onnxruntime-node) is not installed. Install it optionally or use the llama.cpp GGUF backend.',
      );
    }
  }

  async load(): Promise<void> {
    if (this.session) return;
    this.ort = this.loadOrtModule();

    const onnxPath = existsSync(path.join(this.modelDir, 'model_quantized.onnx'))
      ? path.join(this.modelDir, 'model_quantized.onnx')
      : path.join(this.modelDir, 'model.onnx');
    if (!existsSync(onnxPath) && !this.injectedOrt) {
      throw new Error(`ONNX model file not found in ${this.modelDir}`);
    }

    this.tokenizer =
      this.injectedTokenizer ??
      Tokenizer.fromFile(path.join(this.modelDir, 'tokenizer.json'));

    this.session = await this.ort.InferenceSession.create(onnxPath, {
      executionProviders: resolveOrtExecutionProviders(this.device),
      graphOptimizationLevel: 'all',
    });
  }

  async embedBatch(
    texts: string[],
    kind: 'query' | 'document',
    options: { yieldPoint?: () => Promise<void>; signal?: AbortSignal } = {},
  ): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    if (!this.session || !this.ort || !this.tokenizer) {
      await this.load();
    }
    const session = this.session!;
    const ort = this.ort!;
    const tokenizer = this.tokenizer!;
    const output: Float32Array[] = [];

    for (let start = 0; start < texts.length; start += this.batchSize) {
      if (options.signal?.aborted) {
        throw new Error('Embedding cancelled.');
      }
      const slice = texts
        .slice(start, start + this.batchSize)
        .map((t) => formatEmbeddingInput(this.model, t, kind));
      const encoded = tokenizer.encodeBatch(slice, this.maxTokens);

      const feeds: Record<string, OrtTensorLike> = {
        input_ids: new ort.Tensor('int64', encoded.inputIds, [
          encoded.batchSize,
          encoded.seqLen,
        ]),
        attention_mask: new ort.Tensor('int64', encoded.attentionMask, [
          encoded.batchSize,
          encoded.seqLen,
        ]),
      };
      if (session.inputNames.includes('token_type_ids')) {
        feeds.token_type_ids = new ort.Tensor('int64', encoded.tokenTypeIds, [
          encoded.batchSize,
          encoded.seqLen,
        ]);
      }

      const result = await session.run(feeds);
      const pooledTensor =
        result.sentence_embedding ?? result.text_embeds ?? result.pooler_output;
      const hiddenTensor =
        result.last_hidden_state ?? result[session.outputNames[0]];

      let rawVecs: Float32Array[];
      if (pooledTensor && pooledTensor.dims.length === 2) {
        const bCount = pooledTensor.dims[0];
        const hiddenSize = pooledTensor.dims[1];
        rawVecs = [];
        for (let b = 0; b < bCount; b += 1) {
          const vec = new Float32Array(hiddenSize);
          const base = b * hiddenSize;
          for (let h = 0; h < hiddenSize; h += 1) {
            vec[h] = Number(pooledTensor.data[base + h]);
          }
          rawVecs.push(vec);
        }
      } else if (hiddenTensor && hiddenTensor.dims.length === 3) {
        rawVecs = poolHiddenStates(
          hiddenTensor.data,
          hiddenTensor.dims[0],
          hiddenTensor.dims[1],
          hiddenTensor.dims[2],
          encoded.attentionMask,
          this.model.pooling,
        );
      } else {
        throw new Error('Unexpected ONNX embedding output tensor shape.');
      }

      for (const raw of rawVecs) {
        output.push(truncateAndNormalize(raw, this.dims));
      }

      if (options.yieldPoint && start + this.batchSize < texts.length) {
        await options.yieldPoint();
      }
    }

    return output;
  }

  async unload(): Promise<void> {
    if (this.session?.release) {
      await this.session.release();
    }
    this.session = null;
    this.tokenizer = null;
  }
}
