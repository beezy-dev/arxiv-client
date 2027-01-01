import type { ByomSourceConfig } from '../types.ts';

export type PoolingMode = 'mean' | 'last_token' | 'cls';
export type ModelLicense = 'Apache-2.0' | 'CC-BY-NC-4.0' | 'Custom';
export type ModelModality = 'text' | 'text+image';
export type ModelArtifactFormat = 'onnx' | 'gguf';

export interface ModelArtifactFile {
  name: string;
  url: string;
  sizeBytes: number;
  sha256: string;
}

export interface ModelArtifactSpec {
  format: ModelArtifactFormat;
  files: ModelArtifactFile[];
  totalSizeBytes: number;
}

export interface EmbeddingModelSpec {
  slug: string;
  name: string;
  family: 'qwen3' | 'nomic' | 'jina' | 'custom';
  description: string;
  license: ModelLicense;
  requiresLicenseAck: boolean;
  licenseNote: string;
  nativeDims: number;
  defaultDims: number;
  supportedDims: number[];
  maxTokens: number;
  pooling: PoolingMode;
  modality: ModelModality;
  queryPrefix: string;
  documentPrefix: string;
  recommended?: boolean;
  isCustom?: boolean;
  byomSource?: ByomSourceConfig;
  artifacts: ModelArtifactSpec[];
}

export const BUILTIN_EMBEDDING_MODELS: EmbeddingModelSpec[] = [
  {
    slug: 'qwen3-embedding-0.6b',
    name: 'Qwen3-Embedding-0.6B',
    family: 'qwen3',
    description:
      'Recommended default for math, code, and STEM papers. Instruction-prefixed queries with 32k context and Matryoshka truncation.',
    license: 'Apache-2.0',
    requiresLicenseAck: false,
    licenseNote: 'Permissive commercial & research use (Apache-2.0).',
    nativeDims: 1024,
    defaultDims: 512,
    supportedDims: [256, 512, 1024],
    maxTokens: 32768,
    pooling: 'last_token',
    modality: 'text',
    queryPrefix:
      'Instruct: Given a research query, retrieve relevant passages that answer the query\nQuery: ',
    documentPrefix: '',
    recommended: true,
    artifacts: [
      {
        format: 'onnx',
        totalSizeBytes: 640_000_000,
        files: [
          {
            name: 'model_quantized.onnx',
            url: 'https://huggingface.co/onnx-community/Qwen3-Embedding-0.6B-ONNX/resolve/main/onnx/model_quantized.onnx',
            sizeBytes: 629_000_000,
            sha256: '',
          },
          {
            name: 'tokenizer.json',
            url: 'https://huggingface.co/onnx-community/Qwen3-Embedding-0.6B-ONNX/resolve/main/tokenizer.json',
            sizeBytes: 11_000_000,
            sha256: '',
          },
        ],
      },
      {
        format: 'gguf',
        totalSizeBytes: 639_000_000,
        files: [
          {
            name: 'Qwen3-Embedding-0.6B-Q8_0.gguf',
            url: 'https://huggingface.co/Qwen/Qwen3-Embedding-0.6B-GGUF/resolve/main/Qwen3-Embedding-0.6B-Q8_0.gguf',
            sizeBytes: 639_000_000,
            sha256: '',
          },
        ],
      },
    ],
  },
  {
    slug: 'nomic-embed-text-v1.5',
    name: 'Nomic Embed Text v1.5',
    family: 'nomic',
    description:
      'Fast, lightweight general-purpose model ideal for CPU x86_64 and NVIDIA setups. Uses search_query:/search_document: prefixes.',
    license: 'Apache-2.0',
    requiresLicenseAck: false,
    licenseNote: 'Permissive commercial & research use (Apache-2.0).',
    nativeDims: 768,
    defaultDims: 512,
    supportedDims: [256, 512, 768],
    maxTokens: 8192,
    pooling: 'mean',
    modality: 'text',
    queryPrefix: 'search_query: ',
    documentPrefix: 'search_document: ',
    artifacts: [
      {
        format: 'onnx',
        totalSizeBytes: 138_000_000,
        files: [
          {
            name: 'model_quantized.onnx',
            url: 'https://huggingface.co/nomic-ai/nomic-embed-text-v1.5/resolve/main/onnx/model_quantized.onnx',
            sizeBytes: 137_000_000,
            sha256: '',
          },
          {
            name: 'tokenizer.json',
            url: 'https://huggingface.co/nomic-ai/nomic-embed-text-v1.5/resolve/main/tokenizer.json',
            sizeBytes: 712_000,
            sha256: '',
          },
        ],
      },
      {
        format: 'gguf',
        totalSizeBytes: 146_000_000,
        files: [
          {
            name: 'nomic-embed-text-v1.5.Q8_0.gguf',
            url: 'https://huggingface.co/nomic-ai/nomic-embed-text-v1.5-GGUF/resolve/main/nomic-embed-text-v1.5.Q8_0.gguf',
            sizeBytes: 146_000_000,
            sha256: '',
          },
        ],
      },
    ],
  },
  {
    slug: 'jina-embeddings-v3',
    name: 'Jina Embeddings v3',
    family: 'jina',
    description:
      'Multilingual text embedding model with strong retrieval across arXiv, Gutenberg classics, and non-English personal documents.',
    license: 'CC-BY-NC-4.0',
    requiresLicenseAck: true,
    licenseNote:
      'Non-commercial license (CC-BY-NC-4.0). Opt-in only; explicit acknowledgement required before download.',
    nativeDims: 1024,
    defaultDims: 512,
    supportedDims: [256, 512, 1024],
    maxTokens: 8192,
    pooling: 'mean',
    modality: 'text',
    queryPrefix: '',
    documentPrefix: '',
    artifacts: [
      {
        format: 'onnx',
        totalSizeBytes: 587_000_000,
        files: [
          {
            name: 'model_quantized.onnx',
            url: 'https://huggingface.co/jinaai/jina-embeddings-v3/resolve/main/onnx/model_quantized.onnx',
            sizeBytes: 570_000_000,
            sha256: '',
          },
          {
            name: 'tokenizer.json',
            url: 'https://huggingface.co/jinaai/jina-embeddings-v3/resolve/main/tokenizer.json',
            sizeBytes: 17_000_000,
            sha256: '',
          },
        ],
      },
    ],
  },
  {
    slug: 'jina-embeddings-v5.1-omni-nano',
    name: 'Jina Embeddings v5.1 Omni Nano',
    family: 'jina',
    description:
      'Multimodal text + image embedding model preparing unified page/figure retrieval alongside standard text passages.',
    license: 'CC-BY-NC-4.0',
    requiresLicenseAck: true,
    licenseNote:
      'Non-commercial license (CC-BY-NC-4.0). Opt-in only; explicit acknowledgement required before download.',
    nativeDims: 1024,
    defaultDims: 512,
    supportedDims: [256, 512, 1024],
    maxTokens: 8192,
    pooling: 'mean',
    modality: 'text+image',
    queryPrefix: '',
    documentPrefix: '',
    artifacts: [
      {
        format: 'onnx',
        totalSizeBytes: 420_000_000,
        files: [
          {
            name: 'model_quantized.onnx',
            url: 'https://huggingface.co/jinaai/jina-embeddings-v5.1-omni-nano/resolve/main/onnx/model_quantized.onnx',
            sizeBytes: 405_000_000,
            sha256: '',
          },
          {
            name: 'tokenizer.json',
            url: 'https://huggingface.co/jinaai/jina-embeddings-v5.1-omni-nano/resolve/main/tokenizer.json',
            sizeBytes: 15_000_000,
            sha256: '',
          },
        ],
      },
    ],
  },
];

export function getModelSpec(slug: string): EmbeddingModelSpec | undefined {
  return BUILTIN_EMBEDDING_MODELS.find((m) => m.slug === slug);
}

export function formatEmbeddingInput(
  spec: Pick<EmbeddingModelSpec, 'queryPrefix' | 'documentPrefix'>,
  text: string,
  kind: 'query' | 'document',
): string {
  const prefix = kind === 'query' ? spec.queryPrefix : spec.documentPrefix;
  return `${prefix}${text}`;
}

export function l2Normalize(vec: Float32Array): Float32Array {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i += 1) {
    sumSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(sumSq);
  const out = new Float32Array(vec.length);
  if (norm === 0 || !Number.isFinite(norm)) {
    return out;
  }
  const inv = 1 / norm;
  for (let i = 0; i < vec.length; i += 1) {
    out[i] = vec[i] * inv;
  }
  return out;
}

export function truncateAndNormalize(
  vec: Float32Array,
  dims: number,
): Float32Array {
  const target = Math.max(1, Math.min(vec.length, Math.floor(dims)));
  return l2Normalize(vec.subarray(0, target));
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

export function makeVectorStoreSlug(modelSlug: string, dims: number): string {
  const safeSlug = modelSlug.replace(/[^a-zA-Z0-9._-]/g, '_');
  return `${safeSlug}-d${Math.max(1, Math.floor(dims))}`;
}
