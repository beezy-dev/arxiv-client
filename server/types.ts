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

export interface LocalPdfStatus {
  id: string;
  version: string;
  downloaded: boolean;
  sizeBytes: number | null;
  relativePath: string | null;
  source?: 'local' | 'arxiv' | 'gcs';
}
