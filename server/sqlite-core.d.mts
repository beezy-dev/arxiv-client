import type { ArxivPaper, CategoryCount, PaginatedPapersResponse, PaperQuery } from './types.ts';

export const SCHEMA_VERSION: string;

export function sanitizeFtsQuery(raw: string, field?: string): string;
export function extractPublishedAt(paper: ArxivPaper): string;
export function extractYearMonth(paper: ArxivPaper): { yearMonth: string; yymm: string };
export function isIndexValid(dbPath: string, sourcePath: string): boolean;

export interface BuildIndexProgress {
  indexedCount: number;
  bytesRead: number;
  totalBytes: number;
}

export function buildSqliteIndex(options: {
  sourcePath: string;
  dbPath: string;
  onProgress?: (progress: BuildIndexProgress) => void;
  batchSize?: number;
  shouldAbort?: () => boolean;
  yieldBetweenBatches?: boolean;
}): Promise<{ indexedCount: number; totalBytes: number }>;

export class SqliteCatalogReader {
  constructor(dbPath: string, sourcePath: string);
  getTotalCount(): number;
  getTopCategories(limit?: number): CategoryCount[];
  getPaperById(id: string): Promise<ArxivPaper | null>;
  queryPapers(query?: PaperQuery): Promise<PaginatedPapersResponse>;
  close(): void;
}
