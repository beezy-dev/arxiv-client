import type {
  ArxivPaper,
  CatalogueFacet,
  CatalogueId,
  CatalogueSummary,
  DocumentMarkdownResponse,
  LibraryItem,
  ModelComparisonColumn,
  ModelComparisonResponse,
  PaginatedLibraryResponse,
  PdfSource,
  SemanticMapPoint,
  SemanticMapResponse,
  SimilarItemHit,
  SimilarItemsResponse,
  UnifiedLibraryQuery,
} from '../types.ts';
import type { CatalogService } from '../catalog-service.ts';
import { toCanonicalId } from '../chunker.ts';
import { fuseReciprocalRank } from '../embeddings/hybrid-ranker.ts';
import { SemanticService } from '../embeddings/semantic-service.ts';
import { mergeUnifiedQualifiers } from '../query-parser.ts';
import { ArxivProvider } from './arxiv-provider.ts';
import { GutenbergProvider } from './gutenberg-provider.ts';
import { PersonalProvider } from './personal-provider.ts';

export class LibraryHub {
  readonly service: CatalogService;
  readonly arxiv: ArxivProvider;
  readonly gutenberg: GutenbergProvider;
  readonly personal: PersonalProvider;
  readonly semantic: SemanticService;

  constructor(options: {
    service: CatalogService;
    gutenbergCsvPath?: string;
    personalDirs?: string[];
    semanticService?: SemanticService;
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
    this.semantic =
      options.semanticService ??
      new SemanticService({
        cacheDir: options.service.cacheDir,
        passageStore: options.service.passageStore,
      });
    this.semantic.attachQuerySource({
      querySlice: async (slice) => {
        const res = await this.queryItems({
          sources: slice.catalogue ? [slice.catalogue] : undefined,
          facet: slice.facet,
          publishedAfter: slice.publishedAfter,
          pageSize: slice.pageSize,
          offset: slice.offset,
          searchMode: 'keyword',
        });
        return { items: res.items, hasMore: res.hasMore };
      },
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
      const arxivLimit = Math.min(limit, 50);
      const seen = new Set<string>();
      const combined: CatalogueFacet[] = [];
      for (const facet of [
        ...this.arxiv.getFacets(arxivLimit),
        ...this.gutenberg.getFacets(25),
        ...this.personal.getFacets(15),
      ]) {
        if (seen.has(facet.value)) continue;
        seen.add(facet.value);
        combined.push(facet);
      }
      return combined.slice(0, limit);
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
        searchModeUsed: 'keyword',
      };
    }

    const requestedMode = query.searchMode ?? 'keyword';
    if (requestedMode !== 'keyword' && query.q?.trim()) {
      const semanticOutcome = await this.semantic.semanticSearch({
        q: query.q,
        catalogueIds: targets,
        topK: Math.min(200, Math.max(40, (offset + pageSize) * 2)),
      });

      if (!('fallbackReason' in semanticOutcome)) {
        const hydrateCanonical = async (canonicalId: string): Promise<LibraryItem | null> => {
          const colon = canonicalId.indexOf(':');
          if (colon === -1) return null;
          const catId = canonicalId.slice(0, colon);
          const rawId = canonicalId.slice(colon + 1);
          const item = await this.getItem(catId, rawId);
          if (!item) return null;
          if (query.formats && query.formats.length > 0 && !query.formats.includes(item.format)) {
            return null;
          }
          if (query.downloadedOnly && !item.downloaded) return null;
          if (query.excludeDownloaded && item.downloaded) return null;
          if (
            query.language &&
            (!item.language || !item.language.toLowerCase().includes(query.language.toLowerCase()))
          ) {
            return null;
          }
          if (
            query.facet &&
            !item.tags.some((t) => t.toLowerCase().includes(query.facet!.toLowerCase())) &&
            item.format.toLowerCase() !== query.facet.toLowerCase()
          ) {
            return null;
          }
          if (
            query.excludeFacets &&
            query.excludeFacets.length > 0 &&
            query.excludeFacets.some((ex) => {
              const exLower = ex.toLowerCase();
              return item.tags.some((t) => t.toLowerCase() === exLower);
            })
          ) {
            return null;
          }
          if (query.yearMonth?.trim()) {
            const ym = query.yearMonth.trim();
            const iso = /^(\d{4})-(\d{2})$/.exec(ym);
            const yymm = /^(\d{2})(\d{2})$/.exec(ym);
            let prefix: string | null = null;
            if (iso) prefix = `${iso[1]}-${iso[2]}`;
            else if (yymm) {
              const yyyy = Number(yymm[1]) >= 90 ? `19${yymm[1]}` : `20${yymm[1]}`;
              prefix = `${yyyy}-${yymm[2]}`;
            }
            if (prefix && (!item.publishedDate || !item.publishedDate.startsWith(prefix))) {
              return null;
            }
          }
          if (query.publishedAfter && (!item.publishedDate || item.publishedDate < query.publishedAfter)) {
            return null;
          }
          if (query.publishedBefore && (!item.publishedDate || item.publishedDate > query.publishedBefore)) {
            return null;
          }
          if (
            query.author?.trim() &&
            !item.authors.toLowerCase().includes(query.author.trim().toLowerCase())
          ) {
            return null;
          }
          if (
            query.title?.trim() &&
            !item.title.toLowerCase().includes(query.title.trim().toLowerCase())
          ) {
            return null;
          }
          if (query.hasDoi || query.noDoi) {
            const paper = item.metadata?.paper as ArxivPaper | undefined;
            const hasDoiVal = Boolean(paper?.doi && paper.doi.trim().length > 0);
            if (query.hasDoi && !hasDoiVal) return null;
            if (query.noDoi && hasDoiVal) return null;
          }
          if (query.hasJournal || query.noJournal) {
            const paper = item.metadata?.paper as ArxivPaper | undefined;
            const hasJournalVal = Boolean(
              paper?.['journal-ref'] && paper['journal-ref'].trim().length > 0,
            );
            if (query.hasJournal && !hasJournalVal) return null;
            if (query.noJournal && hasJournalVal) return null;
          }
          return item;
        };

        if (requestedMode === 'semantic') {
          const seen = new Set<string>();
          const ordered: LibraryItem[] = [];
          for (const hit of semanticOutcome.hits) {
            if (seen.has(hit.canonicalId)) continue;
            seen.add(hit.canonicalId);
            const item = await hydrateCanonical(hit.canonicalId);
            if (item) ordered.push(item);
          }
          const items = ordered.slice(offset, offset + pageSize);
          return {
            items,
            page,
            pageSize,
            total: ordered.length,
            hasMore: offset + items.length < ordered.length,
            queryTimeMs: Date.now() - start,
            searchModeUsed: 'semantic',
          };
        }

        // Hybrid RRF fusion
        const kwRes = await this.queryItems({
          ...query,
          searchMode: 'keyword',
          page: 1,
          offset: 0,
          pageSize: Math.min(100, Math.max(pageSize, offset + pageSize)),
        });
        const kwMap = new Map(kwRes.items.map((it) => [it.canonicalId, it]));
        const fused = fuseReciprocalRank({
          keywordCanonicalIds: kwRes.items.map((it) => it.canonicalId),
          semanticHits: semanticOutcome.hits,
        });
        const ordered: LibraryItem[] = [];
        for (const ranked of fused) {
          const existing = kwMap.get(ranked.canonicalId);
          if (existing) {
            ordered.push(existing);
          } else {
            const hydrated = await hydrateCanonical(ranked.canonicalId);
            if (hydrated) ordered.push(hydrated);
          }
        }
        const items = ordered.slice(offset, offset + pageSize);
        return {
          items,
          page,
          pageSize,
          total: ordered.length,
          hasMore: offset + items.length < ordered.length,
          queryTimeMs: Date.now() - start,
          matchedPassages: kwRes.matchedPassages,
          searchModeUsed: 'hybrid',
        };
      }

      // Graceful fallback to keyword search when no model or index is ready
      const fallbackRes = await this.queryItems({ ...query, searchMode: 'keyword' });
      return {
        ...fallbackRes,
        searchModeUsed: 'keyword',
        semanticFallbackReason: semanticOutcome.fallbackReason,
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

    // Cross-catalogue federated query: fetch up to `needed` items per active source (chunked by 100)
    const needed = Math.min(500, offset + pageSize);
    const fetchFromSource = async (target: CatalogueId): Promise<PaginatedLibraryResponse> => {
      const items: LibraryItem[] = [];
      const matchedPassages: NonNullable<PaginatedLibraryResponse['matchedPassages']> = {};
      let total: number | null = 0;
      let hasMore = false;
      let fetchedOffset = 0;

      while (fetchedOffset < needed) {
        const chunkSize = Math.min(100, needed - fetchedOffset);
        const subQuery: UnifiedLibraryQuery = {
          ...query,
          page: 1,
          offset: fetchedOffset,
          pageSize: chunkSize,
        };
        const chunk =
          target === 'arxiv'
            ? await this.arxiv.queryItems(subQuery)
            : target === 'gutenberg'
              ? this.gutenberg.queryItems(subQuery)
              : this.personal.queryItems(subQuery);
        items.push(...chunk.items);
        total = chunk.total;
        hasMore = chunk.hasMore;
        if (chunk.matchedPassages) {
          Object.assign(matchedPassages, chunk.matchedPassages);
        }
        if (!chunk.hasMore || chunk.items.length === 0) break;
        fetchedOffset += chunk.items.length;
      }

      return {
        items,
        page: 1,
        pageSize: items.length,
        total,
        hasMore,
        queryTimeMs: 0,
        matchedPassages: Object.keys(matchedPassages).length > 0 ? matchedPassages : undefined,
      };
    };

    const results = await Promise.all(targets.map((target) => fetchFromSource(target)));

    let combined: LibraryItem[] = [];
    let totalSum = 0;
    let totalKnown = true;
    let anyHasMore = false;
    const matchedPassages: NonNullable<PaginatedLibraryResponse['matchedPassages']> = {};

    for (const r of results) {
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

    const useRoundRobin =
      Boolean(query.q?.trim()) && (!query.sort || query.sort === 'relevance');

    if (useRoundRobin) {
      const maxLen = results.reduce((max, r) => Math.max(max, r.items.length), 0);
      for (let idx = 0; idx < maxLen; idx += 1) {
        for (const r of results) {
          if (idx < r.items.length) {
            combined.push(r.items[idx]);
          }
        }
      }
    } else {
      for (const r of results) {
        combined.push(...r.items);
      }
      if (query.sort === 'oldest') {
        combined.sort((a, b) => (a.publishedDate ?? '').localeCompare(b.publishedDate ?? ''));
      } else {
        combined.sort((a, b) => (b.publishedDate ?? '').localeCompare(a.publishedDate ?? ''));
      }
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

  async findSimilarItems(
    catalogueId: CatalogueId,
    itemId: string,
    options: { modelSlug?: string; sources?: CatalogueId[]; limit?: number } = {},
  ): Promise<SimilarItemsResponse> {
    const start = Date.now();
    const sourceItem = await this.getItem(catalogueId, itemId);
    const res = this.semantic.findSimilarByItem({
      catalogueId,
      itemId,
      modelSlug: options.modelSlug,
      targetCatalogues: options.sources,
      limit: options.limit,
    });

    const items: SimilarItemHit[] = [];
    for (const hit of res.hits) {
      const hydrated = await this.getItem(hit.catalogueId, hit.itemId);
      if (hydrated) {
        items.push({
          item: hydrated,
          score: hit.score,
          bestPageNum: hit.pageNum,
        });
      }
    }

    return {
      source: {
        catalogueId,
        itemId,
        canonicalId: toCanonicalId(catalogueId, itemId),
        title: sourceItem?.title,
      },
      modelSlug: res.modelSlug,
      dims: res.dims,
      items,
      queryTimeMs: Date.now() - start,
      error: res.error,
    };
  }

  async buildSemanticMap(
    options: {
      modelSlug?: string;
      sources?: CatalogueId[];
      facet?: string;
      limit?: number;
    } = {},
  ): Promise<SemanticMapResponse> {
    const start = Date.now();
    const res = this.semantic.getMapSamples({
      modelSlug: options.modelSlug,
      catalogueIds: options.sources,
      limit: options.limit,
    });

    const facetLower = options.facet?.trim().toLowerCase() || '';
    const points: SemanticMapPoint[] = [];
    for (const sample of res.samples) {
      const item = await this.getItem(sample.catalogueId, sample.itemId);
      if (!item) continue;
      if (
        facetLower &&
        !item.tags.some((t) => t.toLowerCase().includes(facetLower)) &&
        item.format.toLowerCase() !== facetLower
      ) {
        continue;
      }
      points.push({
        canonicalId: item.canonicalId,
        catalogueId: item.catalogueId,
        itemId: item.id,
        title: item.title,
        authors: item.authors,
        primaryTag: item.tags[0] ?? item.format.toUpperCase(),
        tags: item.tags,
        format: item.format,
        publishedDate: item.publishedDate,
        downloaded: item.downloaded,
        vector: sample.vector,
      });
    }

    return {
      modelSlug: res.modelSlug,
      dims: res.dims,
      totalIndexedItems: res.totalIndexedItems,
      points,
      queryTimeMs: Date.now() - start,
      error: res.error,
    };
  }

  async compareModelsSearch(options: {
    q: string;
    modelSlugs?: string[];
    sources?: CatalogueId[];
    limit?: number;
  }): Promise<ModelComparisonResponse> {
    const start = Date.now();
    const rawCols = await this.semantic.compareModels({
      q: options.q,
      modelSlugs: options.modelSlugs,
      catalogueIds: options.sources,
      limit: options.limit,
    });

    const columns: ModelComparisonColumn[] = [];
    const seenCounts = new Map<string, number>();

    for (const col of rawCols) {
      const items: SimilarItemHit[] = [];
      for (const hit of col.hits) {
        const hydrated = await this.getItem(hit.catalogueId, hit.itemId);
        if (hydrated) {
          items.push({
            item: hydrated,
            score: hit.score,
            bestPageNum: hit.pageNum,
          });
          seenCounts.set(
            hydrated.canonicalId,
            (seenCounts.get(hydrated.canonicalId) ?? 0) + 1,
          );
        }
      }
      columns.push({
        modelSlug: col.spec.slug,
        modelName: col.spec.name,
        dims: col.dims,
        license: col.spec.license,
        activeVectors: col.activeVectors,
        latencyMs: col.latencyMs,
        items,
        error: col.error,
      });
    }

    const overlapCanonicalIds =
      columns.filter((c) => c.items.length > 0).length >= 2
        ? Array.from(seenCounts.entries())
            .filter(([, count]) => count >= 2)
            .map(([id]) => id)
        : [];

    return {
      query: options.q,
      columns,
      overlapCanonicalIds,
      queryTimeMs: Date.now() - start,
    };
  }

  dispose(): void {
    void this.semantic.dispose();
    this.gutenberg.close();
    this.personal.close();
  }

  async disposeAsync(): Promise<void> {
    await this.semantic.dispose();
    this.gutenberg.close();
    this.personal.close();
  }
}
