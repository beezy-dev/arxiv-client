import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type {
  ByomModelInput,
  ByomProbeResult,
  CatalogueId,
  LibraryItem,
  PassageStoreLike,
} from '../types.ts';
import { toCanonicalId } from '../chunker.ts';
import {
  detectComputeEnvironment,
  type BackendKind,
  type ComputeEnvironmentInfo,
  type EmbeddingBackend,
} from './backend.ts';
import {
  ByomRegistry,
  normalizeByomSpec,
  probeEmbeddingBackend,
  validateByomInput,
} from './byom.ts';
import { HttpOpenAiEmbeddingBackend } from './http-openai-backend.ts';
import { LlamaCppBackend } from './llama-cpp-backend.ts';
import {
  BUILTIN_EMBEDDING_MODELS,
  getModelSpec,
  makeVectorStoreSlug,
  type EmbeddingModelSpec,
  type ModelArtifactFormat,
} from './model-catalog.ts';
import {
  LicenseAcknowledgementRequiredError,
  ModelDownloader,
  UnknownModelError,
  type ModelDownloadState,
} from './model-downloader.ts';
import { OnnxEmbeddingBackend } from './onnx-backend.ts';
import {
  DEFAULT_PROBE_TEXT,
  VectorStore,
  type VectorSearchHit,
  type VectorStoreStats,
} from './vector-store.ts';

export type IndexingTier = 'downloaded' | 'slice' | 'archive';

export interface SemanticSettings {
  activeModelSlug: string;
  activeDims: number;
  preferredBackend: 'auto' | BackendKind;
}

export interface SemanticIndexJobStatus {
  state: 'idle' | 'running' | 'paused' | 'completed' | 'cancelled' | 'error';
  tier: IndexingTier | null;
  modelSlug: string | null;
  processed: number;
  embedded: number;
  skipped: number;
  totalEstimate: number | null;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface EmbeddingModelView extends EmbeddingModelSpec {
  installed: boolean;
  installedFormat: ModelArtifactFormat | null;
  downloadState: ModelDownloadState;
  vectorStats: VectorStoreStats | null;
}

export interface SemanticStatusResponse {
  environment: ComputeEnvironmentInfo;
  settings: SemanticSettings;
  activeModelInstalled: boolean;
  activeVectorStats: VectorStoreStats | null;
  indexing: SemanticIndexJobStatus;
}

export type SemanticBackendFactory = (options: {
  spec: EmbeddingModelSpec;
  dims: number;
  modelDir: string;
  format: ModelArtifactFormat;
  env: ComputeEnvironmentInfo;
  preferredBackend: 'auto' | BackendKind;
  cacheDir: string;
}) => EmbeddingBackend;

export interface SemanticQuerySource {
  querySlice(options: {
    catalogue?: CatalogueId;
    facet?: string;
    publishedAfter?: string;
    pageSize: number;
    offset: number;
  }): Promise<{ items: LibraryItem[]; hasMore: boolean }>;
}

const DEFAULT_SETTINGS: SemanticSettings = {
  activeModelSlug: 'qwen3-embedding-0.6b',
  activeDims: 512,
  preferredBackend: 'auto',
};

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export interface SemanticServiceOptions {
  cacheDir: string;
  passageStore: PassageStoreLike;
  querySource?: SemanticQuerySource;
  backendFactory?: SemanticBackendFactory;
  environment?: ComputeEnvironmentInfo;
  globalModelsPath?: string;
}

export class SemanticService {
  readonly cacheDir: string;
  readonly settingsPath: string;
  readonly downloader: ModelDownloader;
  readonly byomRegistry: ByomRegistry;
  private readonly passageStore: PassageStoreLike;
  private querySource?: SemanticQuerySource;
  private readonly backendFactory: SemanticBackendFactory;
  private readonly envOverride?: ComputeEnvironmentInfo;
  private readonly hasCustomBackendFactory: boolean;

  private settings: SemanticSettings;
  private readonly stores = new Map<string, VectorStore>();
  private readonly validatedStores = new Set<string>();
  private activeBackend: EmbeddingBackend | null = null;
  private activeBackendKey: string | null = null;
  private readonly modelBackends = new Map<string, EmbeddingBackend>();
  private readonly activeDownloads = new Map<string, Promise<unknown>>();

  private indexStatus: SemanticIndexJobStatus = {
    state: 'idle',
    tier: null,
    modelSlug: null,
    processed: 0,
    embedded: 0,
    skipped: 0,
    totalEstimate: null,
    error: null,
    startedAt: null,
    finishedAt: null,
  };
  private indexAbort = false;
  private indexPause = false;
  private activeIndexTask: Promise<void> | null = null;

  constructor(options: SemanticServiceOptions) {
    this.cacheDir = options.cacheDir;
    this.settingsPath = path.join(this.cacheDir, 'embeddings-settings.json');
    this.downloader = new ModelDownloader(this.cacheDir);
    this.byomRegistry = new ByomRegistry({
      cacheDir: this.cacheDir,
      globalModelsPath: options.globalModelsPath,
    });
    this.passageStore = options.passageStore;
    this.querySource = options.querySource;
    this.envOverride = options.environment;
    this.hasCustomBackendFactory = Boolean(options.backendFactory);
    this.settings = this.loadSettings();

    this.backendFactory =
      options.backendFactory ??
      (({ spec, dims, modelDir, format, env, preferredBackend, cacheDir }) => {
        if (spec.byomSource?.kind === 'http-openai') {
          return new HttpOpenAiEmbeddingBackend({
            model: spec,
            baseUrl: spec.byomSource.baseUrl,
            modelName: spec.byomSource.modelName,
            apiKeyEnv: spec.byomSource.apiKeyEnv,
            dims,
          });
        }
        if (spec.byomSource?.kind === 'local-gguf') {
          return new LlamaCppBackend({
            model: spec,
            ggufPath: spec.byomSource.ggufPath,
            device: env.selectedDevice,
            dims,
            cacheDir,
          });
        }
        if (spec.byomSource?.kind === 'local-onnx') {
          return new OnnxEmbeddingBackend({
            model: spec,
            modelDir: spec.byomSource.modelDir,
            device: env.selectedDevice,
            dims,
            cacheDir,
          });
        }

        const useLlama =
          preferredBackend === 'llama-cpp' ||
          (preferredBackend === 'auto' && format === 'gguf') ||
          (preferredBackend === 'auto' && !env.onnxRuntimeAvailable && env.llamaServerAvailable && format === 'gguf');

        if (useLlama) {
          const ggufFile = spec.artifacts
            .find((a) => a.format === 'gguf')
            ?.files[0]?.name;
          return new LlamaCppBackend({
            model: spec,
            ggufPath: ggufFile ? path.join(modelDir, ggufFile) : undefined,
            device: env.selectedDevice,
            dims,
            cacheDir,
          });
        }
        return new OnnxEmbeddingBackend({
          model: spec,
          modelDir,
          device: env.selectedDevice,
          dims,
          cacheDir,
        });
      });
  }

  attachQuerySource(source: SemanticQuerySource): void {
    this.querySource = source;
  }

  resolveModelSpec(slug: string): EmbeddingModelSpec | undefined {
    return getModelSpec(slug) ?? this.byomRegistry.get(slug);
  }

  private getAllModelSpecs(): EmbeddingModelSpec[] {
    return [...BUILTIN_EMBEDDING_MODELS, ...this.byomRegistry.list()];
  }

  private isModelInstalled(slug: string): boolean {
    if (this.byomRegistry.get(slug)) return true;
    return this.downloader.isInstalled(slug);
  }

  private loadSettings(): SemanticSettings {
    if (!existsSync(this.settingsPath)) {
      return { ...DEFAULT_SETTINGS };
    }
    try {
      const parsed = JSON.parse(
        readFileSync(this.settingsPath, 'utf8'),
      ) as Partial<SemanticSettings>;
      const spec = this.resolveModelSpec(
        parsed.activeModelSlug ?? DEFAULT_SETTINGS.activeModelSlug,
      );
      const slug = spec?.slug ?? DEFAULT_SETTINGS.activeModelSlug;
      const dims =
        spec && typeof parsed.activeDims === 'number' && spec.supportedDims.includes(parsed.activeDims)
          ? parsed.activeDims
          : spec?.defaultDims ?? DEFAULT_SETTINGS.activeDims;
      const preferredBackend =
        parsed.preferredBackend === 'onnx' ||
        parsed.preferredBackend === 'llama-cpp' ||
        parsed.preferredBackend === 'http-openai' ||
        parsed.preferredBackend === 'mlx'
          ? parsed.preferredBackend
          : 'auto';
      return { activeModelSlug: slug, activeDims: dims, preferredBackend };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  private saveSettings(next: SemanticSettings): void {
    mkdirSync(this.cacheDir, { recursive: true });
    const tmp = `${this.settingsPath}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    renameSync(tmp, this.settingsPath);
    this.settings = next;
  }

  getEnvironment(): ComputeEnvironmentInfo {
    return this.envOverride ?? detectComputeEnvironment({ cacheDir: this.cacheDir });
  }

  getStore(modelSlug: string, dims: number): VectorStore {
    const key = makeVectorStoreSlug(modelSlug, dims);
    let store = this.stores.get(key);
    if (!store) {
      const spec = this.resolveModelSpec(modelSlug);
      store = new VectorStore({
        cacheDir: this.cacheDir,
        modelSlug,
        dims,
        pooling: spec?.pooling,
        queryPrefix: spec?.queryPrefix,
        documentPrefix: spec?.documentPrefix,
      });
      this.stores.set(key, store);
    }
    return store;
  }

  private hasVectorFiles(modelSlug: string, dims: number): boolean {
    const key = makeVectorStoreSlug(modelSlug, dims);
    return existsSync(path.join(this.cacheDir, 'vectors', key, 'slots.sqlite'));
  }

  getStatus(): SemanticStatusResponse {
    const env = this.getEnvironment();
    const activeInstalled =
      this.isModelInstalled(this.settings.activeModelSlug) ||
      this.hasCustomBackendFactory;
    const stats = this.hasVectorFiles(this.settings.activeModelSlug, this.settings.activeDims)
      ? this.getStore(this.settings.activeModelSlug, this.settings.activeDims).getStats()
      : null;

    return {
      environment: env,
      settings: { ...this.settings },
      activeModelInstalled: activeInstalled,
      activeVectorStats: stats,
      indexing: { ...this.indexStatus },
    };
  }

  listModels(): EmbeddingModelView[] {
    return this.getAllModelSpecs().map((spec) => {
      const isCustom = Boolean(spec.isCustom);
      const manifest = isCustom ? null : this.downloader.getInstalledManifest(spec.slug);
      const dims =
        spec.slug === this.settings.activeModelSlug
          ? this.settings.activeDims
          : spec.defaultDims;
      const stats = this.hasVectorFiles(spec.slug, dims)
        ? this.getStore(spec.slug, dims).getStats()
        : null;
      return {
        ...spec,
        installed: isCustom || manifest !== null,
        installedFormat: isCustom
          ? spec.byomSource?.kind === 'local-gguf'
            ? 'gguf'
            : 'onnx'
          : manifest?.format ?? null,
        downloadState: this.downloader.getDownloadState(spec.slug),
        vectorStats: stats,
      };
    });
  }

  /**
   * Registers a custom Bring Your Own Model (local ONNX, local GGUF, or
   * OpenAI-compatible HTTP endpoint) after running an automated probe check.
   */
  async registerCustomModel(
    input: ByomModelInput,
    options: { skipProbe?: boolean; fetchImpl?: typeof fetch } = {},
  ): Promise<{ model: EmbeddingModelSpec; probe: ByomProbeResult }> {
    validateByomInput(input);
    const provisional = normalizeByomSpec(input);

    let probe: ByomProbeResult = {
      ok: true,
      detectedDims: provisional.nativeDims,
      l2Norm: 1,
      latencyMs: 0,
    };
    let probeVector: Float32Array | null = null;

    if (!options.skipProbe) {
      const env = this.getEnvironment();
      const format: ModelArtifactFormat =
        provisional.byomSource?.kind === 'local-gguf' ? 'gguf' : 'onnx';
      const backend =
        provisional.byomSource?.kind === 'http-openai' && options.fetchImpl
          ? new HttpOpenAiEmbeddingBackend({
              model: provisional,
              baseUrl: provisional.byomSource.baseUrl,
              modelName: provisional.byomSource.modelName,
              apiKeyEnv: provisional.byomSource.apiKeyEnv,
              dims: input.nativeDims ? provisional.defaultDims : 0,
              fetchImpl: options.fetchImpl,
            })
          : this.backendFactory({
              spec: provisional,
              dims: input.nativeDims ? provisional.defaultDims : 0,
              modelDir:
                provisional.byomSource?.kind === 'local-onnx'
                  ? provisional.byomSource.modelDir
                  : this.downloader.getModelDir(provisional.slug),
              format,
              env,
              preferredBackend:
                provisional.byomSource?.kind === 'http-openai'
                  ? 'http-openai'
                  : provisional.byomSource?.kind === 'local-gguf'
                    ? 'llama-cpp'
                    : 'onnx',
              cacheDir: this.cacheDir,
            });
      try {
        const res = await probeEmbeddingBackend(backend);
        probe = res.result;
        probeVector = res.probeVector;
      } finally {
        await backend.unload().catch(() => {});
      }
      if (!probe.ok) {
        throw new Error(`Invalid BYOM probe: ${probe.error ?? 'probe failed'}`);
      }
    }

    const finalSpec = normalizeByomSpec(
      input,
      probe.detectedDims > 0 ? probe.detectedDims : undefined,
    );
    const saved = this.byomRegistry.upsert(finalSpec);

    if (probeVector && probeVector.length === saved.defaultDims) {
      const store = this.getStore(saved.slug, saved.defaultDims);
      store.setProbeVector(probeVector, {
        pooling: saved.pooling,
        queryPrefix: saved.queryPrefix,
        documentPrefix: saved.documentPrefix,
      });
    }

    return { model: saved, probe };
  }

  removeCustomModel(slug: string): boolean {
    const removed = this.byomRegistry.remove(slug);
    if (!removed) return false;
    if (this.activeBackend?.model.slug === slug) {
      const toUnload = this.activeBackend;
      this.activeBackend = null;
      this.activeBackendKey = '';
      void toUnload.unload().catch(() => {});
    }
    if (this.settings.activeModelSlug === slug) {
      this.saveSettings({ ...DEFAULT_SETTINGS });
    }
    return true;
  }

  updateSettings(patch: Partial<SemanticSettings>): SemanticSettings {
    const nextSlug = patch.activeModelSlug ?? this.settings.activeModelSlug;
    const spec = this.resolveModelSpec(nextSlug);
    if (!spec) {
      throw new UnknownModelError(nextSlug);
    }
    const nextDims =
      patch.activeDims !== undefined
        ? spec.supportedDims.includes(patch.activeDims)
          ? patch.activeDims
          : (() => {
              throw new Error(
                `Invalid dimension ${patch.activeDims} for '${spec.slug}'. Supported: ${spec.supportedDims.join(', ')}`,
              );
            })()
        : nextSlug !== this.settings.activeModelSlug
          ? spec.defaultDims
          : this.settings.activeDims;

    const validBackends = new Set(['auto', 'onnx', 'llama-cpp', 'http-openai', 'mlx']);
    if (patch.preferredBackend !== undefined && !validBackends.has(patch.preferredBackend)) {
      throw new Error(
        `Invalid preferredBackend '${String(patch.preferredBackend)}'. Allowed: auto, onnx, llama-cpp, http-openai, mlx`,
      );
    }
    const preferredBackend = patch.preferredBackend ?? this.settings.preferredBackend;
    const next: SemanticSettings = {
      activeModelSlug: spec.slug,
      activeDims: nextDims,
      preferredBackend,
    };
    this.saveSettings(next);
    return { ...next };
  }

  async downloadModel(
    slug: string,
    options: {
      format?: ModelArtifactFormat;
      acceptNonCommercialLicense?: boolean;
      fetchImpl?: typeof fetch;
    } = {},
  ) {
    return this.downloader.download(slug, options);
  }

  startModelDownload(
    slug: string,
    options: {
      format?: ModelArtifactFormat;
      acceptNonCommercialLicense?: boolean;
      fetchImpl?: typeof fetch;
    } = {},
  ): ModelDownloadState {
    const spec = getModelSpec(slug);
    if (!spec) {
      throw new UnknownModelError(slug);
    }
    if (spec.requiresLicenseAck && !options.acceptNonCommercialLicense) {
      throw new LicenseAcknowledgementRequiredError(spec);
    }
    if (this.activeDownloads.has(slug)) {
      return this.downloader.getDownloadState(slug);
    }
    const task = this.downloader
      .download(slug, options)
      .catch(() => {
        // Error state is recorded inside ModelDownloader
      })
      .finally(() => {
        this.activeDownloads.delete(slug);
      });
    this.activeDownloads.set(slug, task);
    return this.downloader.getDownloadState(slug);
  }

  cancelModelDownload(slug: string): boolean {
    return this.downloader.cancel(slug);
  }

  resolveStoreDims(modelSlug: string, requestedDims?: number): number {
    const spec = this.resolveModelSpec(modelSlug);
    if (!spec) {
      throw new UnknownModelError(modelSlug);
    }
    if (requestedDims !== undefined) {
      if (!spec.supportedDims.includes(requestedDims)) {
        throw new Error(
          `Invalid dimension ${requestedDims} for '${spec.slug}'. Supported: ${spec.supportedDims.join(', ')}`,
        );
      }
      return requestedDims;
    }
    if (modelSlug === this.settings.activeModelSlug) {
      return this.settings.activeDims;
    }
    return spec.defaultDims;
  }

  private async ensureBackendForModel(
    spec: EmbeddingModelSpec,
    dims: number,
  ): Promise<{ backend: EmbeddingBackend; store: VectorStore }> {
    const env = this.getEnvironment();
    const manifest = this.downloader.getInstalledManifest(spec.slug);
    const format: ModelArtifactFormat = manifest?.format ?? spec.artifacts[0].format;
    const key = `${spec.slug}:${dims}:${this.settings.preferredBackend}:${format}`;

    let backend =
      this.activeBackendKey === key && this.activeBackend
        ? this.activeBackend
        : this.modelBackends.get(key) ?? null;

    if (!backend) {
      backend = this.backendFactory({
        spec,
        dims,
        modelDir: this.downloader.getModelDir(spec.slug),
        format,
        env,
        preferredBackend: this.settings.preferredBackend,
        cacheDir: this.cacheDir,
      });
      this.modelBackends.set(key, backend);
    }

    await backend.load();
    const store = this.getStore(spec.slug, dims);

    const validationKey = `${key}|${store.storeSlug}`;
    if (!this.validatedStores.has(validationKey)) {
      const [probe] = await backend.embedBatch([DEFAULT_PROBE_TEXT], 'document');
      if (store.getStats().hasProbe) {
        store.validateProbe(probe);
      } else if (probe) {
        store.setProbeVector(probe, {
          pooling: spec.pooling,
          queryPrefix: spec.queryPrefix,
          documentPrefix: spec.documentPrefix,
        });
      }
      this.validatedStores.add(validationKey);
    }

    return { backend, store };
  }

  listIndexedModels(): Array<{
    spec: EmbeddingModelSpec;
    dims: number;
    activeVectors: number;
  }> {
    const found: Array<{
      spec: EmbeddingModelSpec;
      dims: number;
      activeVectors: number;
    }> = [];
    for (const spec of this.getAllModelSpecs()) {
      const candidates = Array.from(
        new Set([
          ...(spec.slug === this.settings.activeModelSlug ? [this.settings.activeDims] : []),
          spec.defaultDims,
          ...spec.supportedDims,
        ]),
      );
      for (const dims of candidates) {
        if (!this.hasVectorFiles(spec.slug, dims)) continue;
        const stats = this.getStore(spec.slug, dims).getStats();
        if (stats.activeVectors > 0) {
          found.push({ spec, dims, activeVectors: stats.activeVectors });
          break;
        }
      }
    }
    return found;
  }

  /**
   * Nearest-neighbor lookup reading the source item's vector directly from `vecs.bin`
   * (zero model re-embedding).
   */
  findSimilarByItem(options: {
    catalogueId: CatalogueId;
    itemId: string;
    modelSlug?: string;
    dims?: number;
    targetCatalogues?: CatalogueId[];
    limit?: number;
  }): {
    modelSlug: string;
    dims: number;
    hits: VectorSearchHit[];
    queryTimeMs: number;
    error?: string;
  } {
    const start = Date.now();
    const modelSlug = options.modelSlug?.trim() || this.settings.activeModelSlug;
    const dims = this.resolveStoreDims(modelSlug, options.dims);
    const limit = Math.min(100, Math.max(1, Math.floor(options.limit ?? 20)));

    if (!this.hasVectorFiles(modelSlug, dims)) {
      return {
        modelSlug,
        dims,
        hits: [],
        queryTimeMs: Date.now() - start,
        error: `No semantic index built yet for ${modelSlug} (${dims}d).`,
      };
    }

    const store = this.getStore(modelSlug, dims);
    const itemVec = store.getItemVector(options.catalogueId, options.itemId);
    if (!itemVec) {
      return {
        modelSlug,
        dims,
        hits: [],
        queryTimeMs: Date.now() - start,
        error: `Item '${toCanonicalId(options.catalogueId, options.itemId)}' is not indexed in ${modelSlug} (${dims}d) yet.`,
      };
    }

    const sourceCanonical = toCanonicalId(options.catalogueId, options.itemId);
    const rawHits = store.search(itemVec.vector, {
      topK: Math.min(250, (limit + 1) * 4),
      shortlistK: 480,
      catalogueIds: options.targetCatalogues,
    });

    const bestByCanonical = new Map<string, VectorSearchHit>();
    for (const hit of rawHits) {
      if (hit.canonicalId === sourceCanonical) continue;
      const prev = bestByCanonical.get(hit.canonicalId);
      if (!prev || hit.score > prev.score) {
        bestByCanonical.set(hit.canonicalId, hit);
      }
    }

    const hits = Array.from(bestByCanonical.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);

    return {
      modelSlug,
      dims,
      hits,
      queryTimeMs: Date.now() - start,
    };
  }

  getMapSamples(options: {
    modelSlug?: string;
    dims?: number;
    catalogueIds?: CatalogueId[];
    limit?: number;
  }): {
    modelSlug: string;
    dims: number;
    samples: Array<{
      catalogueId: CatalogueId;
      itemId: string;
      canonicalId: string;
      vector: number[];
    }>;
    totalIndexedItems: number;
    queryTimeMs: number;
    error?: string;
  } {
    const start = Date.now();
    const modelSlug = options.modelSlug?.trim() || this.settings.activeModelSlug;
    const dims = this.resolveStoreDims(modelSlug, options.dims);

    if (!this.hasVectorFiles(modelSlug, dims)) {
      return {
        modelSlug,
        dims,
        samples: [],
        totalIndexedItems: 0,
        queryTimeMs: Date.now() - start,
        error: `No semantic index built yet for ${modelSlug} (${dims}d).`,
      };
    }

    const store = this.getStore(modelSlug, dims);
    const res = store.sampleItemVectors({
      catalogueIds: options.catalogueIds,
      limit: options.limit,
    });
    return {
      modelSlug,
      dims,
      samples: res.samples,
      totalIndexedItems: res.totalIndexedItems,
      queryTimeMs: Date.now() - start,
    };
  }

  async compareModels(options: {
    q: string;
    modelSlugs?: string[];
    catalogueIds?: CatalogueId[];
    limit?: number;
  }): Promise<
    Array<{
      spec: EmbeddingModelSpec;
      dims: number;
      activeVectors: number;
      latencyMs: number;
      hits: VectorSearchHit[];
      error?: string;
    }>
  > {
    const limit = Math.min(30, Math.max(1, Math.floor(options.limit ?? 10)));
    const query = options.q.trim();

    let targets: Array<{ spec: EmbeddingModelSpec; dims: number }>;
    if (options.modelSlugs && options.modelSlugs.length > 0) {
      targets = options.modelSlugs.map((slug) => {
        const spec = this.resolveModelSpec(slug);
        if (!spec) throw new UnknownModelError(slug);
        return { spec, dims: this.resolveStoreDims(slug) };
      });
    } else {
      const indexed = this.listIndexedModels();
      if (indexed.length > 0) {
        targets = indexed.map((entry) => ({ spec: entry.spec, dims: entry.dims }));
      } else {
        const fallbackSpec = this.resolveModelSpec(this.settings.activeModelSlug)!;
        targets = [{ spec: fallbackSpec, dims: this.settings.activeDims }];
      }
    }

    const columns: Array<{
      spec: EmbeddingModelSpec;
      dims: number;
      activeVectors: number;
      latencyMs: number;
      hits: VectorSearchHit[];
      error?: string;
    }> = [];

    for (const target of targets) {
      const colStart = Date.now();
      if (!this.hasVectorFiles(target.spec.slug, target.dims)) {
        columns.push({
          spec: target.spec,
          dims: target.dims,
          activeVectors: 0,
          latencyMs: Date.now() - colStart,
          hits: [],
          error: `No semantic index built yet for ${target.spec.slug} (${target.dims}d).`,
        });
        continue;
      }

      const store = this.getStore(target.spec.slug, target.dims);
      const activeVectors = store.getStats().activeVectors;
      if (activeVectors === 0) {
        columns.push({
          spec: target.spec,
          dims: target.dims,
          activeVectors: 0,
          latencyMs: Date.now() - colStart,
          hits: [],
          error: `Semantic vector store for ${target.spec.slug} is empty.`,
        });
        continue;
      }

      try {
        const { backend } = await this.ensureBackendForModel(target.spec, target.dims);
        const [queryVector] = await backend.embedBatch([query], 'query');
        if (!queryVector) {
          throw new Error('Embedding backend returned no vector.');
        }
        const rawHits = store.search(queryVector, {
          topK: Math.min(200, limit * 4),
          shortlistK: 480,
          catalogueIds: options.catalogueIds,
        });
        const bestByCanonical = new Map<string, VectorSearchHit>();
        for (const hit of rawHits) {
          const prev = bestByCanonical.get(hit.canonicalId);
          if (!prev || hit.score > prev.score) {
            bestByCanonical.set(hit.canonicalId, hit);
          }
        }
        const hits = Array.from(bestByCanonical.values())
          .sort((a, b) => b.score - a.score)
          .slice(0, limit);
        columns.push({
          spec: target.spec,
          dims: target.dims,
          activeVectors,
          latencyMs: Date.now() - colStart,
          hits,
        });
      } catch (err) {
        columns.push({
          spec: target.spec,
          dims: target.dims,
          activeVectors,
          latencyMs: Date.now() - colStart,
          hits: [],
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return columns;
  }

  private async ensureBackend(): Promise<{ backend: EmbeddingBackend; store: VectorStore; spec: EmbeddingModelSpec }> {
    const spec = this.resolveModelSpec(this.settings.activeModelSlug);
    if (!spec) throw new UnknownModelError(this.settings.activeModelSlug);
    const dims = this.settings.activeDims;
    const env = this.getEnvironment();
    const manifest = this.downloader.getInstalledManifest(spec.slug);
    const format: ModelArtifactFormat =
      manifest?.format ??
      spec.artifacts[0]?.format ??
      (spec.byomSource?.kind === 'local-gguf' ? 'gguf' : 'onnx');
    const key = `${spec.slug}:${dims}:${this.settings.preferredBackend}:${format}`;

    if (!this.activeBackend || this.activeBackendKey !== key) {
      if (this.activeBackend) {
        await this.activeBackend.unload();
      }
      this.activeBackend = this.backendFactory({
        spec,
        dims,
        modelDir:
          spec.byomSource?.kind === 'local-onnx'
            ? spec.byomSource.modelDir
            : this.downloader.getModelDir(spec.slug),
        format,
        env,
        preferredBackend: this.settings.preferredBackend,
        cacheDir: this.cacheDir,
      });
      this.activeBackendKey = key;
    }

    await this.activeBackend.load();
    const store = this.getStore(spec.slug, dims);

    // Cache probe vector validation per (backendKey, storeSlug) so searches don't re-embed the probe
    const validationKey = `${key}|${store.storeSlug}`;
    if (!this.validatedStores.has(validationKey)) {
      const [probe] = await this.activeBackend.embedBatch([DEFAULT_PROBE_TEXT], 'document');
      if (store.getStats().hasProbe) {
        store.validateProbe(probe);
      } else if (probe) {
        store.setProbeVector(probe, {
          pooling: spec.pooling,
          queryPrefix: spec.queryPrefix,
          documentPrefix: spec.documentPrefix,
        });
      }
      this.validatedStores.add(validationKey);
    }

    return { backend: this.activeBackend, store, spec };
  }

  async semanticSearch(options: {
    q: string;
    catalogueIds?: CatalogueId[];
    allowedCanonicalIds?: ReadonlySet<string>;
    topK?: number;
    shortlistK?: number;
  }): Promise<
    | {
        hits: VectorSearchHit[];
        modelSlug: string;
        dims: number;
        queryTimeMs: number;
      }
    | { fallbackReason: string }
  > {
    const start = Date.now();
    const query = options.q.trim();
    if (!query) {
      return { fallbackReason: 'Empty query.' };
    }

    const storeExists = this.hasVectorFiles(
      this.settings.activeModelSlug,
      this.settings.activeDims,
    );
    if (!storeExists) {
      return {
        fallbackReason: `No semantic index built yet for ${this.settings.activeModelSlug} (${this.settings.activeDims}d).`,
      };
    }

    const store = this.getStore(this.settings.activeModelSlug, this.settings.activeDims);
    if (store.getStats().activeVectors === 0) {
      return {
        fallbackReason: `Semantic vector store for ${this.settings.activeModelSlug} is empty.`,
      };
    }

    try {
      const { backend } = await this.ensureBackend();
      const [queryVector] = await backend.embedBatch([query], 'query');
      if (!queryVector) {
        return { fallbackReason: 'Embedding backend returned no vector.' };
      }
      const hits = store.search(queryVector, {
        topK: options.topK ?? 30,
        shortlistK: options.shortlistK ?? 480,
        catalogueIds: options.catalogueIds,
        allowedCanonicalIds: options.allowedCanonicalIds,
      });
      return {
        hits,
        modelSlug: this.settings.activeModelSlug,
        dims: this.settings.activeDims,
        queryTimeMs: Date.now() - start,
      };
    } catch (err) {
      return {
        fallbackReason: err instanceof Error ? err.message : String(err),
      };
    }
  }

  startIndexing(options: {
    tier: IndexingTier;
    catalogue?: CatalogueId;
    facet?: string;
    months?: number;
    maxItems?: number;
  }): SemanticIndexJobStatus {
    if (this.activeIndexTask) {
      return { ...this.indexStatus };
    }

    this.indexAbort = false;
    this.indexPause = false;
    this.indexStatus = {
      state: 'running',
      tier: options.tier,
      modelSlug: this.settings.activeModelSlug,
      processed: 0,
      embedded: 0,
      skipped: 0,
      totalEstimate: null,
      error: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };

    const task = this.runIndexJob(options)
      .catch((err) => {
        if (this.indexAbort) {
          this.indexStatus.state = 'cancelled';
        } else {
          this.indexStatus.state = 'error';
          this.indexStatus.error = err instanceof Error ? err.message : String(err);
        }
        this.indexStatus.finishedAt = new Date().toISOString();
      })
      .finally(() => {
        if (this.activeIndexTask === task) {
          this.activeIndexTask = null;
        }
      });

    this.activeIndexTask = task;
    return { ...this.indexStatus };
  }

  private async waitIfPaused(): Promise<void> {
    while (this.indexPause && !this.indexAbort) {
      this.indexStatus.state = 'paused';
      await new Promise((r) => setTimeout(r, 50));
    }
    if (!this.indexAbort && this.indexStatus.state === 'paused') {
      this.indexStatus.state = 'running';
    }
  }

  private async runIndexJob(options: {
    tier: IndexingTier;
    catalogue?: CatalogueId;
    facet?: string;
    months?: number;
    maxItems?: number;
  }): Promise<void> {
    const { backend, store } = await this.ensureBackend();
    const batchSize = 16;

    const flushBatch = async (
      pending: Array<{
        catalogueId: CatalogueId;
        itemId: string;
        chunkKey: string;
        pageNum: number;
        text: string;
      }>,
    ) => {
      if (pending.length === 0) return;
      await this.waitIfPaused();
      if (this.indexAbort) return;

      const vecs = await backend.embedBatch(
        pending.map((p) => p.text),
        'document',
        { yieldPoint: yieldEventLoop },
      );
      store.upsertVectors(
        pending.map((p, idx) => ({
          catalogueId: p.catalogueId,
          itemId: p.itemId,
          chunkKey: p.chunkKey,
          pageNum: p.pageNum,
          vector: vecs[idx],
        })),
      );
      this.indexStatus.embedded += pending.length;
      pending.length = 0;
      await yieldEventLoop();
    };

    if (options.tier === 'downloaded') {
      const pageLimit = 100;
      let offset = 0;
      const maxItems = options.maxItems ?? Number.POSITIVE_INFINITY;
      const pending: Array<{
        catalogueId: CatalogueId;
        itemId: string;
        chunkKey: string;
        pageNum: number;
        text: string;
      }> = [];

      while (!this.indexAbort && this.indexStatus.processed < maxItems) {
        await this.waitIfPaused();
        const rows = this.passageStore.listAllPassageChunks({
          catalogueId: options.catalogue,
          limit: pageLimit,
          offset,
        });
        if (rows.length === 0) break;

        for (const row of rows) {
          if (this.indexAbort || this.indexStatus.processed >= maxItems) break;
          this.indexStatus.processed += 1;
          if (store.hasKey(row.catalogueId, row.itemId, row.contentKey)) {
            this.indexStatus.skipped += 1;
            continue;
          }
          pending.push({
            catalogueId: row.catalogueId,
            itemId: row.itemId,
            chunkKey: row.contentKey,
            pageNum: row.pageNum,
            text: row.text,
          });
          if (pending.length >= batchSize) {
            await flushBatch(pending);
          }
        }
        offset += rows.length;
        if (rows.length < pageLimit) break;
      }
      await flushBatch(pending);
    } else {
      if (!this.querySource) {
        throw new Error('Library query source is not attached for metadata indexing.');
      }
      const cap =
        options.tier === 'slice'
          ? Math.max(1, options.maxItems ?? 2000)
          : Math.max(1, options.maxItems ?? 100_000);
      let publishedAfter: string | undefined;
      if (options.tier === 'slice' && options.months && options.months > 0) {
        const dt = new Date();
        dt.setUTCMonth(dt.getUTCMonth() - options.months);
        publishedAfter = dt.toISOString().slice(0, 10);
      }

      let offset = 0;
      const pending: Array<{
        catalogueId: CatalogueId;
        itemId: string;
        chunkKey: string;
        pageNum: number;
        text: string;
      }> = [];

      while (!this.indexAbort && this.indexStatus.processed < cap) {
        await this.waitIfPaused();
        const pageSize = Math.min(100, cap - this.indexStatus.processed);
        const res = await this.querySource.querySlice({
          catalogue: options.catalogue,
          facet: options.facet,
          publishedAfter,
          pageSize,
          offset,
        });
        if (res.items.length === 0) break;

        for (const item of res.items) {
          if (this.indexAbort || this.indexStatus.processed >= cap) break;
          this.indexStatus.processed += 1;
          const chunkKey = `meta:${item.catalogueId}:${item.id}`;
          if (store.hasKey(item.catalogueId, item.id, chunkKey)) {
            this.indexStatus.skipped += 1;
            continue;
          }
          const text = [item.title, item.authors, item.summary]
            .filter(Boolean)
            .join('\n');
          pending.push({
            catalogueId: item.catalogueId,
            itemId: item.id,
            chunkKey,
            pageNum: 1,
            text,
          });
          if (pending.length >= batchSize) {
            await flushBatch(pending);
          }
        }
        offset += res.items.length;
        if (!res.hasMore) break;
      }
      await flushBatch(pending);
    }

    this.indexStatus.state = this.indexAbort ? 'cancelled' : 'completed';
    this.indexStatus.finishedAt = new Date().toISOString();
  }

  pauseIndexing(): SemanticIndexJobStatus {
    if (this.activeIndexTask) {
      this.indexPause = !this.indexPause;
      this.indexStatus.state = this.indexPause ? 'paused' : 'running';
    }
    return { ...this.indexStatus };
  }

  cancelIndexing(): SemanticIndexJobStatus {
    this.indexAbort = true;
    this.indexPause = false;
    if (this.activeIndexTask) {
      this.indexStatus.state = 'cancelled';
    }
    return { ...this.indexStatus };
  }

  async waitForIndexing(): Promise<void> {
    if (this.activeIndexTask) {
      await this.activeIndexTask;
    }
  }

  async dispose(): Promise<void> {
    this.indexAbort = true;
    this.indexPause = false;
    if (this.activeIndexTask) {
      await this.activeIndexTask;
      this.activeIndexTask = null;
    }
    if (this.activeBackend) {
      await this.activeBackend.unload();
      this.activeBackend = null;
      this.activeBackendKey = null;
    }
    for (const backend of this.modelBackends.values()) {
      await backend.unload();
    }
    this.modelBackends.clear();
    for (const store of this.stores.values()) {
      store.close();
    }
    this.stores.clear();
  }
}
