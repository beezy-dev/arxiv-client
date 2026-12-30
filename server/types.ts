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
