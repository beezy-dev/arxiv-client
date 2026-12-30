import type {
  ArxivPaper,
  CategoryCount,
  DocumentMarkdownResponse,
  IndexStatus,
  LocalPdfStatus,
  PaginatedPapersResponse,
  PaperQuery,
  PassageIndexStatus,
  PassageSearchResponse,
  PdfSource,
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
