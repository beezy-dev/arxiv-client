export interface ArxivVersion {
  version: string;
  created: string;
}

export interface ArxivPaper {
  id: string;
  submitter: string | null;
  authors: string;
  title: string;
  comments: string | null;
  'journal-ref': string | null;
  doi: string | null;
  'report-no': string | null;
  categories: string;
  license: string | null;
  abstract: string;
  versions: ArxivVersion[];
  update_date: string;
  authors_parsed?: string[][];
}

export type PaperSearchField = 'all' | 'title' | 'authors' | 'abstract' | 'id';
export type PaperSortOrder =
  | 'relevance'
  | 'newest'
  | 'oldest'
  | 'id_asc'
  | 'id_desc';
export type CatalogMode = 'streaming' | 'indexing' | 'indexed';
export type PdfSource = 'auto' | 'arxiv' | 'gcs';
export type CatalogueId = 'arxiv' | 'gutenberg' | 'personal' | (string & {});
export type ItemFormat = 'pdf' | 'epub' | 'txt' | 'md' | 'html';
export type SearchMode = 'keyword' | 'semantic' | 'hybrid';
export type BackendKind = 'onnx' | 'llama-cpp' | 'http-openai' | 'mlx';
export type ComputeDevice = 'cuda' | 'coreml' | 'metal' | 'vulkan' | 'cpu';
export type IndexingTier = 'downloaded' | 'slice' | 'archive';
export type PoolingMode = 'mean' | 'last_token' | 'cls';
export type ModelLicense = 'Apache-2.0' | 'CC-BY-NC-4.0' | 'Custom';
export type ModelModality = 'text' | 'text+image';
export type ModelArtifactFormat = 'onnx' | 'gguf';

export type ByomSourceConfig =
  | {
      kind: 'local-onnx';
      modelDir: string;
      modelFile?: string;
      tokenizerFile?: string;
    }
  | {
      kind: 'local-gguf';
      ggufPath: string;
    }
  | {
      kind: 'http-openai';
      baseUrl: string;
      modelName: string;
      apiKeyEnv?: string;
    };

export interface ByomModelInput {
  slug: string;
  name: string;
  description?: string;
  source: ByomSourceConfig;
  nativeDims?: number;
  defaultDims?: number;
  supportedDims?: number[];
  maxTokens?: number;
  pooling?: PoolingMode;
  queryPrefix?: string;
  documentPrefix?: string;
}

export interface ByomProbeResult {
  ok: boolean;
  detectedDims: number;
  l2Norm: number;
  latencyMs: number;
  error?: string;
}

export interface OcrSettings {
  provider: 'http-openai' | 'manual';
  baseUrl: string;
  modelName: string;
  apiKeyEnv: string;
}

export interface OcrSaveResponse {
  saved: boolean;
  catalogueId: CatalogueId;
  itemId: string;
  version: string;
  pageNum: number;
  sidecarPath: string;
  chunksIndexed: number;
}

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

export interface ModelDownloadState {
  slug: string;
  status: 'idle' | 'downloading' | 'verifying' | 'ready' | 'error' | 'cancelled';
  format: ModelArtifactFormat;
  bytesDownloaded: number;
  totalBytes: number;
  percent: number;
  currentFile: string | null;
  error: string | null;
}

export interface VectorStoreStats {
  storeSlug: string;
  modelSlug: string;
  dims: number;
  totalSlots: number;
  activeVectors: number;
  deletedSlots: number;
  codesBytes: number;
  vecsBytes: number;
  hasProbe: boolean;
}

export interface ComputeEnvironmentInfo {
  platform: string;
  arch: string;
  selectedDevice: ComputeDevice;
  availableDevices: ComputeDevice[];
  cpuSimd: string[];
  onnxRuntimeAvailable: boolean;
  llamaServerAvailable: boolean;
  llamaServerPath: string | null;
}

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

export interface SimilarItemHit {
  item: LibraryItem;
  score: number;
  bestPageNum?: number;
}

export interface SimilarItemsResponse {
  source: {
    catalogueId: CatalogueId;
    itemId: string;
    canonicalId: string;
    title?: string;
  };
  modelSlug: string;
  dims: number;
  items: SimilarItemHit[];
  queryTimeMs: number;
  error?: string;
}

export interface SemanticMapPoint {
  canonicalId: string;
  catalogueId: CatalogueId;
  itemId: string;
  title: string;
  authors: string;
  primaryTag: string;
  tags: string[];
  format: ItemFormat;
  publishedDate?: string;
  downloaded: boolean;
  vector: number[];
}

export interface SemanticMapResponse {
  modelSlug: string;
  dims: number;
  totalIndexedItems: number;
  points: SemanticMapPoint[];
  queryTimeMs: number;
  error?: string;
}

export interface ModelComparisonColumn {
  modelSlug: string;
  modelName: string;
  dims: number;
  license: ModelLicense;
  activeVectors: number;
  latencyMs: number;
  items: SimilarItemHit[];
  error?: string;
}

export interface ModelComparisonResponse {
  query: string;
  columns: ModelComparisonColumn[];
  overlapCanonicalIds: string[];
  queryTimeMs: number;
}

export interface PassageChunkRow {
  catalogueId: CatalogueId;
  itemId: string;
  version: string;
  pageNum: number;
  contentKey: string;
  text: string;
}

export interface PassageStoreLike {
  listAllPassageChunks(options?: {
    catalogueId?: string;
    limit?: number;
    offset?: number;
  }): PassageChunkRow[];
}

export interface LibraryItem {
  catalogueId: CatalogueId;
  id: string;
  canonicalId: string;
  title: string;
  authors: string;
  summary: string;
  tags: string[];
  format: ItemFormat;
  availableFormats: ItemFormat[];
  language?: string;
  publishedDate?: string;
  updatedDate?: string;
  downloaded: boolean;
  localPath?: string | null;
  externalUrl?: string | null;
  downloadUrl?: string | null;
  version?: string;
  metadata?: Record<string, unknown>;
}

export interface CatalogueFacet {
  value: string;
  label: string;
  count: number | null;
}

export interface CatalogueSummary {
  id: CatalogueId;
  name: string;
  description: string;
  enabled: boolean;
  itemCount: number | null;
  downloadedCount: number;
  status: 'ready' | 'indexing' | 'streaming' | 'empty' | 'error';
  progressPercent?: number;
  error?: string | null;
}

export interface PersonalSourceConfig {
  id: string;
  name: string;
  path: string;
  addedAt: string;
}

export interface UnifiedLibraryQuery {
  q?: string;
  sources?: CatalogueId[];
  excludeSources?: CatalogueId[];
  formats?: ItemFormat[];
  language?: string;
  facet?: string;
  excludeFacets?: string[];
  author?: string;
  title?: string;
  yearMonth?: string;
  publishedAfter?: string;
  publishedBefore?: string;
  hasDoi?: boolean;
  noDoi?: boolean;
  hasJournal?: boolean;
  noJournal?: boolean;
  downloadedOnly?: boolean;
  excludeDownloaded?: boolean;
  sort?: PaperSortOrder;
  searchMode?: SearchMode;
  page?: number;
  pageSize?: number;
  offset?: number;
}

export interface PaginatedLibraryResponse {
  items: LibraryItem[];
  page: number;
  pageSize: number;
  total: number | null;
  hasMore: boolean;
  queryTimeMs: number;
  matchedPassages?: Record<string, PassageMatch[]>;
  searchModeUsed?: SearchMode;
  semanticFallbackReason?: string;
}

export interface PassageMatch {
  catalogueId: CatalogueId;
  itemId: string;
  canonicalId: string;
  paperId: string;
  version: string;
  pageNum: number;
  ordinal: number;
  charStart: number;
  charEnd: number;
  snippet: string;
  text: string;
  score: number;
  matchedTerms: string[];
}

export interface PassageSearchResponse {
  items: PassageMatch[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  queryTimeMs: number;
}

export interface PassageIndexStatus {
  indexedFiles: number;
  totalChunks: number;
  totalOccurrences: number;
  lowTextPages: number;
  queued: number;
  activeItemId: string | null;
}

export interface ExtractedPageMarkdown {
  pageNum: number;
  markdown: string;
  charCount: number;
  lowText: boolean;
  hasImages: boolean;
}

export interface DocumentMarkdownResponse {
  catalogueId: CatalogueId;
  itemId: string;
  canonicalId: string;
  version: string;
  pageCount: number;
  pages: ExtractedPageMarkdown[];
  fullMarkdown: string;
}

export interface PaperQuery {
  q?: string;
  field?: PaperSearchField;
  category?: string;
  categories?: string[];
  excludeCategories?: string[];
  author?: string;
  title?: string;
  yearMonth?: string;
  publishedAfter?: string;
  publishedBefore?: string;
  hasDoi?: boolean;
  noDoi?: boolean;
  hasJournal?: boolean;
  noJournal?: boolean;
  downloadedOnly?: boolean;
  excludeDownloaded?: boolean;
  ids?: string[];
  excludeIds?: string[];
  sort?: PaperSortOrder;
  searchMode?: SearchMode;
  page?: number;
  pageSize?: number;
  offset?: number;
}

export interface PaginatedPapersResponse {
  items: ArxivPaper[];
  page: number;
  pageSize: number;
  total: number | null;
  hasMore: boolean;
  mode: CatalogMode;
  partial: boolean;
  queryTimeMs: number;
  matchedPassages?: Record<string, PassageMatch[]>;
  searchModeUsed?: SearchMode;
  semanticFallbackReason?: string;
}

export interface CategoryCount {
  code: string;
  count: number | null;
}

export interface IndexStatus {
  mode: CatalogMode;
  indexedCount: number;
  estimatedTotal: number | null;
  progressPercent: number;
  fileSizeBytes: number;
  filePath: string;
  error: string | null;
}

export const ARXIV_KAGGLE_DATASET_URL =
  'https://www.kaggle.com/datasets/Cornell-University/arxiv';

export interface ArxivSettings {
  metadataPath: string;
  exists: boolean;
  fileSizeBytes: number;
  cacheDir: string;
  localPdfDir: string;
  dbPath: string;
  kaggleUrl: string;
  indexStatus: IndexStatus;
}

export interface MetadataPathValidation {
  path: string;
  valid: boolean;
  exists: boolean;
  sizeBytes: number;
  reason: string | null;
  firstRecord: { id: string; title: string } | null;
}

export interface PathCompletionEntry {
  path: string;
  name: string;
  isDirectory: boolean;
}

export interface PathCompletionResponse {
  baseDir: string;
  entries: PathCompletionEntry[];
}

export interface LocalPdfStatus {
  id: string;
  version: string;
  downloaded: boolean;
  sizeBytes: number | null;
  relativePath: string | null;
  source?: 'local' | 'arxiv' | 'gcs';
}
