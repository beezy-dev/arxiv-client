import type {
  ArxivPaper,
  CatalogueFacet,
  CatalogueSummary,
  DocumentMarkdownResponse,
  LibraryItem,
  PaginatedLibraryResponse,
  PdfSource,
  UnifiedLibraryQuery,
} from '../types.ts';
import type { CatalogService } from '../catalog-service.ts';
import { toCanonicalId } from '../chunker.ts';
import { getArxivLinks, getLatestVersion } from '../gcs-utils.ts';
import {
  downloadAndSavePdf,
  listDownloadedArxivIds,
} from '../pdf-proxy.ts';

function getPublishedDate(paper: ArxivPaper): string {
  const created = paper.versions?.[0]?.created;
  if (created) {
    const ms = Date.parse(created);
    if (!Number.isNaN(ms)) {
      return new Date(ms).toISOString().slice(0, 10);
    }
  }
  return paper.update_date || '';
}

function cleanLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function arxivPaperToLibraryItem(
  paper: ArxivPaper,
  downloadedIds: ReadonlySet<string>,
): LibraryItem {
  const latestVersion = getLatestVersion(paper);
  const links = getArxivLinks(paper, latestVersion);
  const tags = paper.categories
    ? paper.categories.trim().split(/\s+/).filter(Boolean)
    : [];

  return {
    catalogueId: 'arxiv',
    id: paper.id,
    canonicalId: toCanonicalId('arxiv', paper.id),
    title: cleanLine(paper.title),
    authors: cleanLine(paper.authors),
    summary: cleanLine(paper.abstract),
    tags,
    format: 'pdf',
    availableFormats: ['pdf'],
    language: 'en',
    publishedDate: getPublishedDate(paper),
    updatedDate: paper.update_date || undefined,
    downloaded: downloadedIds.has(paper.id),
    externalUrl: links.absUrl,
    downloadUrl: links.pdfUrl,
    version: latestVersion,
    metadata: { paper },
  };
}

export class ArxivProvider {
  readonly id = 'arxiv' as const;
  private readonly service: CatalogService;

  constructor(service: CatalogService) {
    this.service = service;
  }

  getSummary(): CatalogueSummary {
    const status = this.service.getStatus();
    const downloadedCount = listDownloadedArxivIds(this.service.localPdfDir).size;
    return {
      id: 'arxiv',
      name: 'arXiv',
      description: 'Local OAI metadata snapshot (3.3M+ scientific preprints) with on-demand PDF storage.',
      enabled: true,
      itemCount: status.mode === 'indexed' ? status.indexedCount : status.estimatedTotal,
      downloadedCount,
      status: status.error
        ? 'error'
        : status.mode === 'indexed'
          ? 'ready'
          : status.mode === 'indexing'
            ? 'indexing'
            : 'streaming',
      progressPercent: status.progressPercent,
      error: status.error,
    };
  }

  getFacets(limit = 40): CatalogueFacet[] {
    return this.service.getCategories(limit).map((c) => ({
      value: c.code,
      label: c.code,
      count: c.count,
    }));
  }

  async queryItems(query: UnifiedLibraryQuery): Promise<PaginatedLibraryResponse> {
    if (query.formats && query.formats.length > 0 && !query.formats.includes('pdf')) {
      return {
        items: [],
        page: query.page ?? 1,
        pageSize: query.pageSize ?? 20,
        total: 0,
        hasMore: false,
        queryTimeMs: 0,
      };
    }
    if (query.language && query.language.toLowerCase() !== 'en') {
      return {
        items: [],
        page: query.page ?? 1,
        pageSize: query.pageSize ?? 20,
        total: 0,
        hasMore: false,
        queryTimeMs: 0,
      };
    }

    const downloadedIds = listDownloadedArxivIds(this.service.localPdfDir);
    const res = await this.service.queryPapers({
      q: query.q,
      category: query.facet,
      excludeCategories: query.excludeFacets,
      author: query.author,
      title: query.title,
      yearMonth: query.yearMonth,
      publishedAfter: query.publishedAfter,
      publishedBefore: query.publishedBefore,
      hasDoi: query.hasDoi,
      noDoi: query.noDoi,
      hasJournal: query.hasJournal,
      noJournal: query.noJournal,
      downloadedOnly: query.downloadedOnly,
      excludeDownloaded: query.excludeDownloaded,
      sort: query.sort,
      page: query.page,
      pageSize: query.pageSize,
      offset: query.offset,
    });

    const items = res.items.map((paper) =>
      arxivPaperToLibraryItem(paper, downloadedIds),
    );
    const matchedPassages: Record<string, NonNullable<typeof res.matchedPassages>[string]> = {};
    if (res.matchedPassages) {
      for (const [paperId, matches] of Object.entries(res.matchedPassages)) {
        matchedPassages[toCanonicalId('arxiv', paperId)] = matches;
      }
    }

    return {
      items,
      page: res.page,
      pageSize: res.pageSize,
      total: res.total,
      hasMore: res.hasMore,
      queryTimeMs: res.queryTimeMs,
      matchedPassages:
        Object.keys(matchedPassages).length > 0 ? matchedPassages : undefined,
    };
  }

  async getItem(id: string): Promise<LibraryItem | null> {
    const paper = await this.service.getPaperById(id);
    if (!paper) return null;
    const downloadedIds = listDownloadedArxivIds(this.service.localPdfDir);
    return arxivPaperToLibraryItem(paper, downloadedIds);
  }

  async downloadItem(
    id: string,
    options: { source?: PdfSource; version?: string } = {},
    fetchImpl?: typeof fetch,
  ) {
    let version = options.version;
    if (!version) {
      const paper = await this.service.getPaperById(id);
      if (paper) version = getLatestVersion(paper);
    }
    const status = await downloadAndSavePdf(
      id,
      {
        localPdfDir: this.service.localPdfDir,
        source: options.source ?? 'auto',
        version,
      },
      fetchImpl,
    );
    this.service.enqueuePdfIndex(status.id, status.version, 'arxiv');
    return status;
  }

  async getItemContent(
    id: string,
    version?: string,
  ): Promise<DocumentMarkdownResponse | null> {
    return this.service.getDocumentMarkdown(id, version, 'arxiv');
  }
}
