import type {
  ArxivPaper,
  ArxivSettings,
  ByomModelInput,
  ByomProbeResult,
  MetadataPathValidation,
  OcrSaveResponse,
  OcrSettings,
  PathCompletionResponse,
  CatalogueFacet,
  CatalogueSummary,
  CategoryCount,
  DocumentMarkdownResponse,
  IndexStatus,
  LibraryItem,
  LocalPdfStatus,
  PaginatedLibraryResponse,
  PaginatedPapersResponse,
  PaperQuery,
  PassageIndexStatus,
  PassageSearchResponse,
  PdfSource,
  PersonalSourceConfig,
  UnifiedLibraryQuery,
  EmbeddingModelView,
  IndexingTier,
  SemanticIndexJobStatus,
  SemanticSettings,
  SemanticStatusResponse,
  SimilarItemHit,
  SimilarItemsResponse,
  SemanticMapPoint,
  SemanticMapResponse,
  ModelComparisonColumn,
  ModelComparisonResponse,
} from '../../server/types.ts';
import { encodeArxivIdForPath, gcsJsonApiUrl } from './arxiv.ts';

export async function fetchStatus(signal?: AbortSignal): Promise<IndexStatus> {
  const res = await fetch('/api/status', { signal });
  if (!res.ok) {
    throw new Error(`Failed to fetch status (${res.status})`);
  }
  return (await res.json()) as IndexStatus;
}

export async function fetchCategories(
  limit = 40,
  signal?: AbortSignal,
): Promise<CategoryCount[]> {
  const res = await fetch(`/api/categories?limit=${limit}`, { signal });
  if (!res.ok) {
    throw new Error(`Failed to fetch categories (${res.status})`);
  }
  const data = (await res.json()) as { categories: CategoryCount[] };
  return data.categories;
}

export async function fetchPapers(
  query: PaperQuery,
  signal?: AbortSignal,
): Promise<PaginatedPapersResponse> {
  const params = new URLSearchParams();
  if (query.q?.trim()) params.set('q', query.q.trim());
  if (query.field) params.set('field', query.field);
  if (query.category?.trim()) params.set('category', query.category.trim());
  if (query.yearMonth?.trim()) params.set('yearMonth', query.yearMonth.trim());
  if (query.hasDoi) params.set('hasDoi', 'true');
  if (query.hasJournal) params.set('hasJournal', 'true');
  if (query.downloadedOnly) params.set('downloadedOnly', 'true');
  if (query.sort) params.set('sort', query.sort);
  if (query.searchMode && query.searchMode !== 'keyword') {
    params.set('searchMode', query.searchMode);
  }
  if (query.page) params.set('page', String(query.page));
  if (query.pageSize) params.set('pageSize', String(query.pageSize));

  const res = await fetch(`/api/papers?${params.toString()}`, { signal });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to query catalogue (${res.status})`);
  }
  return (await res.json()) as PaginatedPapersResponse;
}

export async function fetchPaperById(
  id: string,
  signal?: AbortSignal,
): Promise<ArxivPaper> {
  const res = await fetch(`/api/papers/${encodeArxivIdForPath(id)}`, { signal });
  if (!res.ok) {
    throw new Error(`Paper not found: ${id}`);
  }
  return (await res.json()) as ArxivPaper;
}

export async function fetchPdfStatus(
  id: string,
  version?: string,
  signal?: AbortSignal,
): Promise<LocalPdfStatus> {
  const params = new URLSearchParams();
  if (version) params.set('version', version);
  const qs = params.toString();
  const res = await fetch(
    `/api/pdf-status/${encodeArxivIdForPath(id)}${qs ? `?${qs}` : ''}`,
    { signal },
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to check local PDF status (${res.status})`);
  }
  return (await res.json()) as LocalPdfStatus;
}

export async function downloadPaperPdf(
  id: string,
  options?: { source?: PdfSource; version?: string },
): Promise<LocalPdfStatus> {
  const params = new URLSearchParams();
  if (options?.source) params.set('source', options.source);
  if (options?.version) params.set('version', options.version);
  const qs = params.toString();
  const res = await fetch(
    `/api/pdf-download/${encodeArxivIdForPath(id)}${qs ? `?${qs}` : ''}`,
    { method: 'POST' },
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to download PDF (${res.status})`);
  }
  return (await res.json()) as LocalPdfStatus;
}

export async function fetchPassages(
  params: {
    q: string;
    catalogue?: string;
    paperId?: string;
    limit?: number;
    offset?: number;
  },
  signal?: AbortSignal,
): Promise<PassageSearchResponse> {
  const qs = new URLSearchParams({ q: params.q });
  if (params.catalogue) qs.set('catalogue', params.catalogue);
  if (params.paperId) qs.set('paperId', params.paperId);
  if (params.limit !== undefined) qs.set('limit', String(params.limit));
  if (params.offset !== undefined) qs.set('offset', String(params.offset));
  const res = await fetch(`/api/passages?${qs.toString()}`, { signal });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to search passages (${res.status})`);
  }
  return (await res.json()) as PassageSearchResponse;
}

export async function fetchPassageStatus(
  signal?: AbortSignal,
): Promise<PassageIndexStatus> {
  const res = await fetch('/api/passages/status', { signal });
  if (!res.ok) {
    throw new Error(`Failed to fetch passage status (${res.status})`);
  }
  return (await res.json()) as PassageIndexStatus;
}

export async function fetchDocumentMarkdown(
  id: string,
  options?: { version?: string; catalogue?: string },
  signal?: AbortSignal,
): Promise<DocumentMarkdownResponse> {
  const qs = new URLSearchParams();
  if (options?.version) qs.set('version', options.version);
  if (options?.catalogue) qs.set('catalogue', options.catalogue);
  const queryStr = qs.toString();
  const res = await fetch(
    `/api/passages/markdown/${encodeArxivIdForPath(id)}${queryStr ? `?${queryStr}` : ''}`,
    { signal },
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to load Markdown (${res.status})`);
  }
  return (await res.json()) as DocumentMarkdownResponse;
}

export async function fetchCatalogues(
  signal?: AbortSignal,
): Promise<CatalogueSummary[]> {
  const res = await fetch('/api/catalogues', { signal });
  if (!res.ok) {
    throw new Error(`Failed to fetch catalogues (${res.status})`);
  }
  const data = (await res.json()) as { catalogues: CatalogueSummary[] };
  return data.catalogues;
}

export async function fetchCatalogueFacets(
  catalogueId: string,
  limit = 40,
  signal?: AbortSignal,
): Promise<CatalogueFacet[]> {
  const res = await fetch(
    `/api/catalogues/${encodeURIComponent(catalogueId)}/facets?limit=${limit}`,
    { signal },
  );
  if (!res.ok) {
    throw new Error(`Failed to fetch facets (${res.status})`);
  }
  const data = (await res.json()) as { facets: CatalogueFacet[] };
  return data.facets;
}

export async function fetchLibraryItems(
  query: UnifiedLibraryQuery,
  signal?: AbortSignal,
): Promise<PaginatedLibraryResponse> {
  const params = new URLSearchParams();
  if (query.q?.trim()) params.set('q', query.q.trim());
  if (query.sources?.length) params.set('source', query.sources.join(','));
  if (query.excludeSources?.length) params.set('excludeSource', query.excludeSources.join(','));
  if (query.formats?.length) params.set('format', query.formats.join(','));
  if (query.language?.trim()) params.set('lang', query.language.trim());
  if (query.facet?.trim()) params.set('facet', query.facet.trim());
  if (query.downloadedOnly) params.set('downloadedOnly', 'true');
  if (query.sort) params.set('sort', query.sort);
  if (query.searchMode && query.searchMode !== 'keyword') {
    params.set('searchMode', query.searchMode);
  }
  if (query.page) params.set('page', String(query.page));
  if (query.pageSize) params.set('pageSize', String(query.pageSize));
  if (query.offset !== undefined) params.set('offset', String(query.offset));

  const res = await fetch(`/api/items?${params.toString()}`, { signal });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to query library (${res.status})`);
  }
  return (await res.json()) as PaginatedLibraryResponse;
}

export async function fetchItemContent(
  catalogueId: string,
  itemId: string,
  version?: string,
  signal?: AbortSignal,
): Promise<DocumentMarkdownResponse> {
  const qs = new URLSearchParams();
  if (version) qs.set('version', version);
  const queryStr = qs.toString();
  const res = await fetch(
    `/api/items/${encodeURIComponent(catalogueId)}/${encodeArxivIdForPath(itemId)}/content${queryStr ? `?${queryStr}` : ''}`,
    { signal },
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to load content (${res.status})`);
  }
  return (await res.json()) as DocumentMarkdownResponse;
}

export async function downloadLibraryItem(
  catalogueId: string,
  itemId: string,
  options?: { format?: string; source?: PdfSource; version?: string },
): Promise<{ id: string; format?: string; version?: string; sizeBytes?: number }> {
  const qs = new URLSearchParams();
  if (options?.format) qs.set('format', options.format);
  if (options?.source) qs.set('source', options.source);
  if (options?.version) qs.set('version', options.version);
  const queryStr = qs.toString();
  const res = await fetch(
    `/api/items/${encodeURIComponent(catalogueId)}/${encodeArxivIdForPath(itemId)}/download${queryStr ? `?${queryStr}` : ''}`,
    { method: 'POST' },
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to download item (${res.status})`);
  }
  return (await res.json()) as { id: string; format?: string; version?: string; sizeBytes?: number };
}

export async function syncGutenbergCatalog(
  localCsvPath?: string,
): Promise<{ imported: number; summary: CatalogueSummary }> {
  const res = await fetch('/api/gutenberg/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(localCsvPath?.trim() ? { localCsvPath: localCsvPath.trim() } : {}),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to sync Gutenberg catalog (${res.status})`);
  }
  return (await res.json()) as { imported: number; summary: CatalogueSummary };
}

export async function fetchPersonalSources(
  signal?: AbortSignal,
): Promise<PersonalSourceConfig[]> {
  const res = await fetch('/api/personal/sources', { signal });
  if (!res.ok) {
    throw new Error(`Failed to fetch personal sources (${res.status})`);
  }
  const data = (await res.json()) as { sources: PersonalSourceConfig[] };
  return data.sources;
}

export async function addPersonalSource(
  dirPath: string,
  name?: string,
): Promise<{ source: PersonalSourceConfig; scan: { scanned: number; indexed: number; removed: number; summary: CatalogueSummary } }> {
  const res = await fetch('/api/personal/sources', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: dirPath, name }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to add personal folder (${res.status})`);
  }
  return (await res.json()) as {
    source: PersonalSourceConfig;
    scan: { scanned: number; indexed: number; removed: number; summary: CatalogueSummary };
  };
}

export async function removePersonalSource(sourceId: string): Promise<void> {
  const res = await fetch(`/api/personal/sources/${encodeURIComponent(sourceId)}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to remove folder (${res.status})`);
  }
}

export async function scanPersonalSources(): Promise<{
  scanned: number;
  indexed: number;
  removed: number;
  summary: CatalogueSummary;
}> {
  const res = await fetch('/api/personal/scan', { method: 'POST' });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to scan personal sources (${res.status})`);
  }
  return (await res.json()) as {
    scanned: number;
    indexed: number;
    removed: number;
    summary: CatalogueSummary;
  };
}

export async function fetchSemanticStatus(
  signal?: AbortSignal,
): Promise<SemanticStatusResponse> {
  const res = await fetch('/api/semantic/status', { signal });
  if (!res.ok) throw new Error(`Failed to fetch semantic status (${res.status})`);
  return (await res.json()) as SemanticStatusResponse;
}

export async function registerCustomEmbeddingModel(
  input: ByomModelInput & { skipProbe?: boolean },
): Promise<{
  model: EmbeddingModelView;
  probe: ByomProbeResult;
  status: SemanticStatusResponse;
}> {
  const res = await fetch('/api/semantic/models/custom', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to register custom model (${res.status})`);
  }
  return (await res.json()) as {
    model: EmbeddingModelView;
    probe: ByomProbeResult;
    status: SemanticStatusResponse;
  };
}

export async function removeCustomEmbeddingModel(
  slug: string,
): Promise<{ removed: boolean; status: SemanticStatusResponse }> {
  const res = await fetch(
    `/api/semantic/models/custom/${encodeURIComponent(slug)}`,
    { method: 'DELETE' },
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to remove custom model (${res.status})`);
  }
  return (await res.json()) as { removed: boolean; status: SemanticStatusResponse };
}

export async function fetchOcrSettings(
  signal?: AbortSignal,
): Promise<OcrSettings> {
  const res = await fetch('/api/ocr/settings', { signal });
  if (!res.ok) throw new Error(`Failed to fetch OCR settings (${res.status})`);
  return (await res.json()) as OcrSettings;
}

export async function updateOcrSettings(
  patch: Partial<OcrSettings>,
): Promise<OcrSettings> {
  const res = await fetch('/api/ocr/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to update OCR settings (${res.status})`);
  }
  return (await res.json()) as OcrSettings;
}

export async function runPageOcr(options: {
  imageDataUrl: string;
  prompt?: string;
  overrideSettings?: Partial<OcrSettings>;
}): Promise<{ markdown: string; modelName: string }> {
  const res = await fetch('/api/ocr/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `OCR failed (${res.status})`);
  }
  return (await res.json()) as { markdown: string; modelName: string };
}

export async function saveOcrTranscript(input: {
  catalogueId: string;
  itemId: string;
  version: string;
  pageNum: number;
  markdown: string;
}): Promise<OcrSaveResponse> {
  const res = await fetch('/api/ocr/save', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to save OCR transcript (${res.status})`);
  }
  return (await res.json()) as OcrSaveResponse;
}

export async function fetchSemanticModels(
  signal?: AbortSignal,
): Promise<EmbeddingModelView[]> {
  const res = await fetch('/api/semantic/models', { signal });
  if (!res.ok) throw new Error(`Failed to fetch embedding models (${res.status})`);
  const data = (await res.json()) as { models: EmbeddingModelView[] };
  return data.models;
}

export async function downloadSemanticModel(
  slug: string,
  options?: { format?: 'onnx' | 'gguf'; acceptNonCommercialLicense?: boolean },
): Promise<{ status: SemanticStatusResponse }> {
  const res = await fetch(`/api/semantic/models/${encodeURIComponent(slug)}/download`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options ?? {}),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to download model (${res.status})`);
  }
  return (await res.json()) as { status: SemanticStatusResponse };
}

export async function cancelSemanticModelDownload(
  slug: string,
): Promise<{ cancelled: boolean }> {
  const res = await fetch(
    `/api/semantic/models/${encodeURIComponent(slug)}/cancel`,
    { method: 'POST' },
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to cancel download (${res.status})`);
  }
  return (await res.json()) as { cancelled: boolean };
}

export async function fetchSimilarItems(
  catalogueId: string,
  itemId: string,
  options?: { model?: string; sources?: string[]; limit?: number },
  signal?: AbortSignal,
): Promise<SimilarItemsResponse> {
  const qs = new URLSearchParams();
  if (options?.model) qs.set('model', options.model);
  if (options?.sources?.length) qs.set('source', options.sources.join(','));
  if (options?.limit !== undefined) qs.set('limit', String(options.limit));
  const queryStr = qs.toString();
  const res = await fetch(
    `/api/items/${encodeURIComponent(catalogueId)}/${encodeArxivIdForPath(itemId)}/similar${queryStr ? `?${queryStr}` : ''}`,
    { signal },
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to find similar items (${res.status})`);
  }
  return (await res.json()) as SimilarItemsResponse;
}

export async function fetchSemanticMap(
  options?: { model?: string; sources?: string[]; facet?: string; limit?: number },
  signal?: AbortSignal,
): Promise<SemanticMapResponse> {
  const res = await fetch('/api/semantic/map', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options ?? {}),
    signal,
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to load semantic map (${res.status})`);
  }
  return (await res.json()) as SemanticMapResponse;
}

export async function compareSemanticModels(
  options: { q: string; models?: string[]; sources?: string[]; limit?: number },
  signal?: AbortSignal,
): Promise<ModelComparisonResponse> {
  const res = await fetch('/api/semantic/compare', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
    signal,
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to compare models (${res.status})`);
  }
  return (await res.json()) as ModelComparisonResponse;
}

export async function updateSemanticSettings(
  patch: Partial<SemanticSettings>,
): Promise<{ settings: SemanticSettings; status: SemanticStatusResponse }> {
  const res = await fetch('/api/semantic/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to update embedding settings (${res.status})`);
  }
  return (await res.json()) as {
    settings: SemanticSettings;
    status: SemanticStatusResponse;
  };
}

export async function startSemanticIndex(options: {
  tier: IndexingTier;
  catalogue?: string;
  facet?: string;
  months?: number;
  maxItems?: number;
}): Promise<SemanticIndexJobStatus> {
  const res = await fetch('/api/semantic/index', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to start semantic indexing (${res.status})`);
  }
  return (await res.json()) as SemanticIndexJobStatus;
}

export async function pauseSemanticIndex(): Promise<SemanticIndexJobStatus> {
  const res = await fetch('/api/semantic/index/pause', { method: 'POST' });
  if (!res.ok) throw new Error(`Failed to pause indexing (${res.status})`);
  return (await res.json()) as SemanticIndexJobStatus;
}

export async function cancelSemanticIndex(): Promise<SemanticIndexJobStatus> {
  const res = await fetch('/api/semantic/index/cancel', { method: 'POST' });
  if (!res.ok) throw new Error(`Failed to cancel indexing (${res.status})`);
  return (await res.json()) as SemanticIndexJobStatus;
}

export async function fetchArxivSettings(
  signal?: AbortSignal,
): Promise<ArxivSettings> {
  const res = await fetch('/api/settings/arxiv', { signal });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to fetch arXiv settings (${res.status})`);
  }
  return (await res.json()) as ArxivSettings;
}

export async function fetchPathCompletions(
  partialPath: string,
  kind: 'file' | 'directory' = 'file',
  signal?: AbortSignal,
): Promise<PathCompletionResponse> {
  const qs = new URLSearchParams({ path: partialPath, kind });
  const res = await fetch(`/api/fs/autocomplete?${qs.toString()}`, { signal });
  if (!res.ok) {
    return { baseDir: '', entries: [] };
  }
  const data = (await res.json().catch(() => null)) as Partial<PathCompletionResponse> | null;
  return {
    baseDir: typeof data?.baseDir === 'string' ? data.baseDir : '',
    entries: Array.isArray(data?.entries) ? data.entries : [],
  };
}

export async function validateArxivMetadataPath(
  metadataPath: string,
  signal?: AbortSignal,
): Promise<MetadataPathValidation> {
  const res = await fetch('/api/settings/arxiv/validate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ metadataPath }),
    signal,
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to validate path (${res.status})`);
  }
  return (await res.json()) as MetadataPathValidation;
}

export async function fetchLibraryItem(
  catalogueId: string,
  itemId: string,
  signal?: AbortSignal,
): Promise<LibraryItem> {
  const res = await fetch(
    `/api/items/${encodeURIComponent(catalogueId)}/${encodeArxivIdForPath(itemId)}`,
    { signal },
  );
  if (!res.ok) {
    throw new Error(`Item not found: ${catalogueId}:${itemId}`);
  }
  return (await res.json()) as LibraryItem;
}

export async function updateArxivSettings(
  metadataPath: string,
  rebuild = true,
): Promise<ArxivSettings> {
  const res = await fetch('/api/settings/arxiv', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ metadataPath: metadataPath.trim(), rebuild }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to update arXiv settings (${res.status})`);
  }
  return (await res.json()) as ArxivSettings;
}

export type {
  ArxivSettings,
  ByomModelInput,
  ByomProbeResult,
  EmbeddingModelView,
  IndexingTier,
  LibraryItem,
  ModelComparisonColumn,
  ModelComparisonResponse,
  OcrSaveResponse,
  OcrSettings,
  SemanticIndexJobStatus,
  SemanticMapPoint,
  SemanticMapResponse,
  SemanticSettings,
  SemanticStatusResponse,
  SimilarItemHit,
  SimilarItemsResponse,
};

export async function triggerIndexRebuild(): Promise<IndexStatus> {
  const res = await fetch('/api/index/rebuild', { method: 'POST' });
  if (!res.ok) {
    throw new Error(`Failed to start rebuild (${res.status})`);
  }
  return (await res.json()) as IndexStatus;
}

export interface GcsObjectItem {
  name: string;
  size: string;
  updated: string;
  contentType?: string;
}

export interface GcsListResponse {
  prefixes?: string[];
  items?: GcsObjectItem[];
  nextPageToken?: string;
}

export async function listGcsObjects(
  prefix: string,
  pageToken?: string,
  signal?: AbortSignal,
): Promise<GcsListResponse> {
  const url = gcsJsonApiUrl(prefix, pageToken);
  const res = await fetch(url, { signal });
  if (!res.ok) {
    throw new Error(`GCS API returned HTTP ${res.status}`);
  }
  return (await res.json()) as GcsListResponse;
}
