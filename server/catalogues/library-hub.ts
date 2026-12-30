import type {
  CatalogueFacet,
  CatalogueId,
  CatalogueSummary,
  DocumentMarkdownResponse,
  LibraryItem,
  PaginatedLibraryResponse,
  PdfSource,
  UnifiedLibraryQuery,
} from '../types.ts';
import type { CatalogService } from '../catalog-service.ts';
import { mergeUnifiedQualifiers } from '../query-parser.ts';
import { ArxivProvider } from './arxiv-provider.ts';
import { GutenbergProvider } from './gutenberg-provider.ts';
import { PersonalProvider } from './personal-provider.ts';

export class LibraryHub {
  readonly service: CatalogService;
  readonly arxiv: ArxivProvider;
  readonly gutenberg: GutenbergProvider;
  readonly personal: PersonalProvider;

  constructor(options: {
    service: CatalogService;
    gutenbergCsvPath?: string;
    personalDirs?: string[];
  }) {
    this.service = options.service;
    this.arxiv = new ArxivProvider(options.service);
    this.gutenberg = new GutenbergProvider({
      cacheDir: options.service.cacheDir,
      passageStore: options.service.passageStore,
      localCsvPath: options.gutenbergCsvPath ?? process.env.GUTENBERG_CATALOG_PATH,
    });
    const envDirs = process.env.PERSONAL_LIBRARY_DIRS
      ? process.env.PERSONAL_LIBRARY_DIRS.split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;
    this.personal = new PersonalProvider({
      cacheDir: options.service.cacheDir,
      passageStore: options.service.passageStore,
      initialDirs: options.personalDirs ?? envDirs,
    });
  }

  listCatalogues(): CatalogueSummary[] {
    return [
      this.arxiv.getSummary(),
      this.gutenberg.getSummary(),
      this.personal.getSummary(),
    ];
  }

  getFacets(catalogueId: CatalogueId, limit = 40): CatalogueFacet[] {
    if (catalogueId === 'arxiv') return this.arxiv.getFacets(limit);
    if (catalogueId === 'gutenberg') return this.gutenberg.getFacets(limit);
    if (catalogueId === 'personal') return this.personal.getFacets(limit);
    if (catalogueId === 'all') {
      return [
        ...this.arxiv.getFacets(15),
        ...this.gutenberg.getFacets(15),
        ...this.personal.getFacets(10),
      ].slice(0, limit);
    }
    return [];
  }

  private resolveTargetCatalogues(query: UnifiedLibraryQuery): CatalogueId[] {
    const all: CatalogueId[] = ['arxiv', 'gutenberg', 'personal'];
    const include =
      query.sources && query.sources.length > 0
        ? all.filter((id) => query.sources!.includes(id))
        : all;
    if (query.excludeSources && query.excludeSources.length > 0) {
      return include.filter((id) => !query.excludeSources!.includes(id));
    }
    return include;
  }

  async queryItems(
    rawQuery: UnifiedLibraryQuery = {},
  ): Promise<PaginatedLibraryResponse> {
    const start = Date.now();
    const query = mergeUnifiedQualifiers(rawQuery);
    const page = Math.max(1, Math.floor(query.page ?? 1));
    const pageSize = Math.min(100, Math.max(1, Math.floor(query.pageSize ?? 20)));
    const offset =
      typeof query.offset === 'number' && query.offset >= 0
        ? Math.floor(query.offset)
        : (page - 1) * pageSize;

    const targets = this.resolveTargetCatalogues(query);
    if (targets.length === 0) {
      return {
        items: [],
        page,
        pageSize,
        total: 0,
        hasMore: false,
        queryTimeMs: Date.now() - start,
      };
    }

    if (targets.length === 1) {
      const target = targets[0];
      let res: PaginatedLibraryResponse;
      if (target === 'arxiv') {
        res = await this.arxiv.queryItems(query);
      } else if (target === 'gutenberg') {
        res = this.gutenberg.queryItems(query);
      } else {
        res = this.personal.queryItems(query);
      }

      if (query.q?.trim() && res.items.length > 0) {
        const extraPassages = this.service.passageStore.getPassagesForCanonicalItems(
          res.items.map((item) => ({ catalogueId: item.catalogueId, itemId: item.id })),
          query.q,
          2,
        );
        if (Object.keys(extraPassages).length > 0) {
          res = {
            ...res,
            matchedPassages: { ...(res.matchedPassages ?? {}), ...extraPassages },
          };
        }
      }
      return res;
    }

    // Cross-catalogue federated query: fetch enough rows from each active source
    const perSourceLimit = Math.min(100, Math.max(pageSize, Math.ceil((offset + pageSize) / targets.length) + 10));
    const results = await Promise.all(
      targets.map(async (target) => {
        const subQuery: UnifiedLibraryQuery = {
          ...query,
          page: 1,
          offset: 0,
          pageSize: perSourceLimit,
        };
        if (target === 'arxiv') return this.arxiv.queryItems(subQuery);
        if (target === 'gutenberg') return this.gutenberg.queryItems(subQuery);
        return this.personal.queryItems(subQuery);
      }),
    );

    const combined: LibraryItem[] = [];
    let totalSum = 0;
    let totalKnown = true;
    let anyHasMore = false;
    const matchedPassages: NonNullable<PaginatedLibraryResponse['matchedPassages']> = {};

    for (const r of results) {
      combined.push(...r.items);
      if (r.total === null) {
        totalKnown = false;
      } else {
        totalSum += r.total;
      }
      if (r.hasMore) anyHasMore = true;
      if (r.matchedPassages) {
        Object.assign(matchedPassages, r.matchedPassages);
      }
    }

    // Sort merged results cleanly: downloaded items & latest date first when browsing
    if (query.sort === 'oldest') {
      combined.sort((a, b) => (a.publishedDate ?? '').localeCompare(b.publishedDate ?? ''));
    } else if (!query.q?.trim() || query.sort === 'newest') {
      combined.sort((a, b) => (b.publishedDate ?? '').localeCompare(a.publishedDate ?? ''));
    }

    const items = combined.slice(offset, offset + pageSize);
    if (query.q?.trim() && items.length > 0) {
      const canonicalPassages = this.service.passageStore.getPassagesForCanonicalItems(
        items.map((item) => ({ catalogueId: item.catalogueId, itemId: item.id })),
        query.q,
        2,
      );
      Object.assign(matchedPassages, canonicalPassages);
    }

    return {
      items,
      page,
      pageSize,
      total: totalKnown ? totalSum : null,
      hasMore: anyHasMore || offset + items.length < combined.length,
      queryTimeMs: Date.now() - start,
      matchedPassages:
        Object.keys(matchedPassages).length > 0 ? matchedPassages : undefined,
    };
  }

  async getItem(catalogueId: CatalogueId, itemId: string): Promise<LibraryItem | null> {
    if (catalogueId === 'arxiv') return this.arxiv.getItem(itemId);
    if (catalogueId === 'gutenberg') return this.gutenberg.getItem(itemId);
    if (catalogueId === 'personal') return this.personal.getItem(itemId);
    return null;
  }

  async downloadItem(
    catalogueId: CatalogueId,
    itemId: string,
    options: { format?: string; source?: PdfSource; version?: string } = {},
    fetchImpl?: typeof fetch,
  ) {
    if (catalogueId === 'arxiv') {
      return this.arxiv.downloadItem(
        itemId,
        { source: options.source, version: options.version },
        fetchImpl,
      );
    }
    if (catalogueId === 'gutenberg') {
      const fmt = options.format === 'txt' ? 'txt' : 'epub';
      return this.gutenberg.downloadBook(itemId, fmt, fetchImpl);
    }
    throw new Error(`Downloads are not supported for catalogue '${catalogueId}'.`);
  }

  async getItemContent(
    catalogueId: CatalogueId,
    itemId: string,
    version?: string,
  ): Promise<DocumentMarkdownResponse | null> {
    if (catalogueId === 'arxiv') return this.arxiv.getItemContent(itemId, version);
    if (catalogueId === 'gutenberg') return this.gutenberg.getBookContent(itemId, version);
    if (catalogueId === 'personal') return this.personal.getItemContent(itemId);
    return null;
  }

  readPersonalRawFile(itemId: string) {
    return this.personal.readRawFile(itemId);
  }

  dispose(): void {
    this.gutenberg.close();
    this.personal.close();
  }
}
