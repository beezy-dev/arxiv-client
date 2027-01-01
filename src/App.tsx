import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  IconAlertTriangle,
  IconSearch,
  IconX,
} from '@tabler/icons-react';
import type {
  ArxivPaper,
  CatalogueFacet,
  CatalogueSummary,
  CategoryCount,
  IndexStatus,
  LibraryItem,
  PaginatedLibraryResponse,
  PaginatedPapersResponse,
  PaperSearchField,
  PaperSortOrder,
  PassageMatch,
  SearchMode,
} from '../server/types.ts';
import {
  parseSearchQuery,
  removeQualifierToken,
} from '../server/query-parser.ts';
import {
  fetchCatalogueFacets,
  fetchCatalogues,
  fetchCategories,
  fetchLibraryItems,
  fetchPaperById,
  fetchPapers,
  fetchStatus,
  triggerIndexRebuild,
} from '@/lib/api';
import {
  applyThemePreference,
  getStoredThemePreference,
  getSystemColorScheme,
  subscribeToThemeStorage,
  type ThemePreference,
} from '@/lib/theme';
import { Header, type AppSection } from '@/components/Header';
import { FilterBar, type ViewMode } from '@/components/FilterBar';
import { CategorySidebar } from '@/components/CategorySidebar';
import { PaperCard } from '@/components/PaperCard';
import { PaperTable } from '@/components/PaperTable';
import { PaginationBar } from '@/components/PaginationBar';
import {
  PaperDetailDialog,
  type DialogLayoutMode,
} from '@/components/PaperDetailDialog';
import {
  CatalogueRail,
  type ActiveCatalogue,
} from '@/components/CatalogueRail';
import { LibraryItemCard } from '@/components/LibraryItemCard';
import { DocumentReaderDialog } from '@/components/DocumentReaderDialog';
import { SourcesPanel, type SourcesTab } from '@/components/SourcesPanel';
import { SimilarItemsDialog } from '@/components/SimilarItemsDialog';
import { SemanticMap } from '@/components/SemanticMap';
import { ModelComparisonPanel } from '@/components/ModelComparisonPanel';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';

const QUEUE_STORAGE_KEY = 'arxiv-bulk-queue-v1';

function loadSavedQueue(): ArxivPaper[] {
  try {
    const raw = localStorage.getItem(QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ArxivPaper[]) : [];
  } catch {
    return [];
  }
}

export function App() {
  const [section, setSection] = useState<AppSection>('catalogue');
  const [sourcesTab, setSourcesTab] = useState<SourcesTab>('personal');
  const [theme, setTheme] = useState<ThemePreference>(() =>
    getStoredThemePreference(),
  );
  const [systemScheme, setSystemScheme] = useState<'light' | 'dark'>(() =>
    getSystemColorScheme(),
  );

  // Server status & categories
  const [status, setStatus] = useState<IndexStatus | null>(null);
  const [categories, setCategories] = useState<CategoryCount[]>([]);
  const prevModeRef = useRef<IndexStatus['mode'] | null>(null);

  // Query state
  const [searchText, setSearchText] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [field, setField] = useState<PaperSearchField>('all');
  const [category, setCategory] = useState('');
  const [yearMonth, setYearMonth] = useState('');
  const [hasDoi, setHasDoi] = useState(false);
  const [hasJournal, setHasJournal] = useState(false);
  const [downloadedOnly, setDownloadedOnly] = useState(false);
  const [sort, setSort] = useState<PaperSortOrder>('newest');
  const [searchMode, setSearchMode] = useState<SearchMode>('keyword');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [viewMode, setViewMode] = useState<ViewMode>('cards');
  const [queryNonce, setQueryNonce] = useState(0);

  // Results state
  const [results, setResults] = useState<PaginatedPapersResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Multi-catalogue state
  const [activeCatalogue, setActiveCatalogue] = useState<ActiveCatalogue>('arxiv');
  const [catalogues, setCatalogues] = useState<CatalogueSummary[]>([]);
  const [unifiedFacets, setUnifiedFacets] = useState<CatalogueFacet[]>([]);
  const [unifiedFacet, setUnifiedFacet] = useState('');
  const [unifiedResults, setUnifiedResults] = useState<PaginatedLibraryResponse | null>(null);
  const [unifiedLoading, setUnifiedLoading] = useState(false);
  const [unifiedError, setUnifiedError] = useState<string | null>(null);
  const [unifiedQueryText, setUnifiedQueryText] = useState('');
  const [debouncedUnifiedQuery, setDebouncedUnifiedQuery] = useState('');
  const [unifiedDownloadedOnly, setUnifiedDownloadedOnly] = useState(false);
  const [unifiedSort, setUnifiedSort] = useState<PaperSortOrder>('newest');
  const [unifiedSearchMode, setUnifiedSearchMode] = useState<SearchMode>('keyword');
  const [unifiedPage, setUnifiedPage] = useState(1);
  const [unifiedPageSize, setUnifiedPageSize] = useState(20);
  const [unifiedNonce, setUnifiedNonce] = useState(0);
  const parsedUnifiedQuery = useMemo(
    () => parseSearchQuery(unifiedQueryText),
    [unifiedQueryText],
  );

  // Active non-arXiv reader item
  const [activeLibraryItem, setActiveLibraryItem] = useState<LibraryItem | null>(null);
  const [docInitialSection, setDocInitialSection] = useState<number | undefined>(undefined);
  const [docHighlightQuery, setDocHighlightQuery] = useState<string | undefined>(undefined);
  const [similarSource, setSimilarSource] = useState<{
    catalogueId: string;
    itemId: string;
    title?: string;
  } | null>(null);

  // Selected paper for modal + embedded PDF reader
  const [activePaper, setActivePaper] = useState<ArxivPaper | null>(null);
  const [dialogLayout, setDialogLayout] = useState<DialogLayoutMode>('split');
  const [dialogInitialPage, setDialogInitialPage] = useState<number | undefined>(undefined);
  const [dialogInitialVersion, setDialogInitialVersion] = useState<string | undefined>(undefined);
  const [dialogHighlightQuery, setDialogHighlightQuery] = useState<string | undefined>(undefined);

  // Bulk GCS download queue
  const [selectedQueue, setSelectedQueue] = useState<ArxivPaper[]>(() =>
    loadSavedQueue(),
  );
  const selectedIds = useMemo(
    () => new Set(selectedQueue.map((p) => p.id)),
    [selectedQueue],
  );

  // Live polite announcements
  const [announcement, setAnnouncement] = useState('');
  const announce = useCallback((message: string) => {
    setAnnouncement('');
    window.setTimeout(() => setAnnouncement(message), 20);
  }, []);

  // Theme sync
  useEffect(() => {
    const mq =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;
    if (!mq) return;
    const onChange = (e: MediaQueryListEvent) =>
      setSystemScheme(e.matches ? 'dark' : 'light');
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => subscribeToThemeStorage(setTheme), []);

  const handleThemeChange = (next: ThemePreference) => {
    setTheme(next);
    applyThemePreference(next);
  };

  // Persist bulk queue
  useEffect(() => {
    try {
      localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(selectedQueue));
    } catch {
      // ignore storage errors
    }
  }, [selectedQueue]);

  // Debounce search text
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchText);
      setPage(1);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchText]);

  // Debounce unified search text
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedUnifiedQuery(unifiedQueryText);
      setUnifiedPage(1);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [unifiedQueryText]);

  const loadCatalogues = useCallback(async () => {
    try {
      const list = await fetchCatalogues();
      setCatalogues(list);
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    void loadCatalogues();
  }, [loadCatalogues]);

  useEffect(() => {
    if (activeCatalogue === 'arxiv') return;
    const controller = new AbortController();
    fetchCatalogueFacets(activeCatalogue, 30, controller.signal)
      .then(setUnifiedFacets)
      .catch(() => setUnifiedFacets([]));
    return () => controller.abort();
  }, [activeCatalogue, unifiedNonce]);

  useEffect(() => {
    if (section !== 'catalogue' || activeCatalogue === 'arxiv') return;
    const controller = new AbortController();
    setUnifiedLoading(true);
    setUnifiedError(null);
    fetchLibraryItems(
      {
        q: debouncedUnifiedQuery || undefined,
        sources: activeCatalogue === 'all' ? undefined : [activeCatalogue],
        facet: unifiedFacet || undefined,
        downloadedOnly: unifiedDownloadedOnly,
        sort: unifiedSort,
        searchMode: unifiedSearchMode,
        page: unifiedPage,
        pageSize: unifiedPageSize,
      },
      controller.signal,
    )
      .then((data) => {
        setUnifiedResults(data);
        setUnifiedLoading(false);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setUnifiedError(err instanceof Error ? err.message : String(err));
        setUnifiedLoading(false);
      });
    return () => controller.abort();
  }, [
    section,
    activeCatalogue,
    debouncedUnifiedQuery,
    unifiedFacet,
    unifiedDownloadedOnly,
    unifiedSort,
    unifiedSearchMode,
    unifiedPage,
    unifiedPageSize,
    unifiedNonce,
  ]);

  // Fetch categories
  const loadCategories = useCallback(async () => {
    try {
      const cats = await fetchCategories(40);
      setCategories(cats);
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    void loadCategories();
  }, [loadCategories]);

  // Poll server index status
  useEffect(() => {
    let active = true;
    let timer: number | undefined;

    const poll = async () => {
      try {
        const nextStatus = await fetchStatus();
        if (!active) return;
        const prevMode = prevModeRef.current;
        prevModeRef.current = nextStatus.mode;
        setStatus(nextStatus);

        if (prevMode && prevMode !== 'indexed' && nextStatus.mode === 'indexed') {
          void loadCategories();
          setQueryNonce((n) => n + 1);
          announce('Local SQLite search index is ready.');
        }

        if (nextStatus.mode === 'indexing') {
          timer = window.setTimeout(() => void poll(), 2000);
        }
      } catch {
        // non-fatal
      }
    };

    void poll();
    return () => {
      active = false;
      if (timer) window.clearTimeout(timer);
    };
  }, [announce, loadCategories]);

  // Fetch papers whenever query params change
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    fetchPapers(
      {
        q: debouncedQuery || undefined,
        field,
        category: category || undefined,
        yearMonth: yearMonth || undefined,
        hasDoi,
        hasJournal,
        downloadedOnly,
        sort,
        searchMode,
        page,
        pageSize,
      },
      controller.signal,
    )
      .then((data) => {
        setResults(data);
        setLoading(false);
        const countLabel =
          data.total !== null
            ? `${data.total.toLocaleString('en-US')} papers found`
            : `${data.items.length} papers loaded`;
        announce(`Catalogue updated: ${countLabel}.`);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      });

    return () => controller.abort();
  }, [
    debouncedQuery,
    field,
    category,
    yearMonth,
    hasDoi,
    hasJournal,
    downloadedOnly,
    sort,
    searchMode,
    page,
    pageSize,
    queryNonce,
    announce,
  ]);

  // Document title reflects current section/paper
  useEffect(() => {
    if (activePaper) {
      document.title = `${activePaper.id} | Talamasca Library`;
    } else if (activeLibraryItem) {
      document.title = `${activeLibraryItem.title} | Talamasca Library`;
    } else if (section === 'bulk') {
      document.title = 'Sources & Bulk | Talamasca Library';
    } else if (section === 'map') {
      document.title = 'Semantic Map | Talamasca Library';
    } else if (section === 'compare') {
      document.title = 'Model Comparison | Talamasca Library';
    } else {
      document.title = 'Talamasca Library';
    }
  }, [activePaper, activeLibraryItem, section]);

  const toggleSelectPaper = useCallback(
    (paper: ArxivPaper) => {
      setSelectedQueue((prev) => {
        if (prev.some((p) => p.id === paper.id)) {
          announce(`Removed ${paper.id} from bulk queue`);
          return prev.filter((p) => p.id !== paper.id);
        }
        announce(`Added ${paper.id} to bulk queue`);
        return [...prev, paper];
      });
    },
    [announce],
  );

  const handleInspect = useCallback(
    (paper: ArxivPaper, initialLayout: DialogLayoutMode = 'split') => {
      setDialogLayout(initialLayout);
      setDialogInitialPage(undefined);
      setDialogInitialVersion(undefined);
      setDialogHighlightQuery(debouncedQuery.trim() || undefined);
      setActivePaper(paper);
    },
    [debouncedQuery],
  );

  const handleInspectPassage = useCallback(
    (paper: ArxivPaper, passage: PassageMatch) => {
      setDialogLayout('split');
      setDialogInitialPage(passage.pageNum);
      setDialogInitialVersion(passage.version);
      setDialogHighlightQuery(debouncedQuery.trim() || passage.matchedTerms.join(' ') || undefined);
      setActivePaper(paper);
    },
    [debouncedQuery],
  );

  const handleSelectCategory = useCallback((code: string) => {
    setCategory(code);
    setPage(1);
    setSection('catalogue');
  }, []);

  const openEmbeddingsSettings = useCallback(() => {
    setSourcesTab('embeddings');
    setSection('bulk');
  }, []);

  const handleFindSimilarPaper = useCallback((paper: ArxivPaper) => {
    setSimilarSource({
      catalogueId: 'arxiv',
      itemId: paper.id,
      title: paper.title.replace(/\s+/g, ' ').trim(),
    });
  }, []);

  const handleFindSimilarItem = useCallback((item: LibraryItem) => {
    setSimilarSource({
      catalogueId: item.catalogueId,
      itemId: item.id,
      title: item.title,
    });
  }, []);

  const handleOpenLibraryItem = useCallback(
    async (item: LibraryItem, pageNum?: number) => {
      if (item.catalogueId === 'arxiv') {
        const embeddedPaper = item.metadata?.paper as ArxivPaper | undefined;
        const paper = embeddedPaper ?? (await fetchPaperById(item.id).catch(() => null));
        if (paper) {
          setDialogLayout('split');
          setDialogInitialPage(pageNum);
          setDialogInitialVersion(undefined);
          setActivePaper(paper);
          return;
        }
      }
      setDocInitialSection(pageNum ?? 1);
      setDocHighlightQuery(undefined);
      setActiveLibraryItem(item);
    },
    [],
  );

  const handleClearAll = () => {
    setSearchText('');
    setDebouncedQuery('');
    setField('all');
    setCategory('');
    setYearMonth('');
    setHasDoi(false);
    setHasJournal(false);
    setDownloadedOnly(false);
    setSort('newest');
    setPage(1);
  };

  const handleRebuildIndex = async () => {
    try {
      const next = await triggerIndexRebuild();
      setStatus(next);
      prevModeRef.current = next.mode;
      announce('Started rebuilding local SQLite search index.');
    } catch (err) {
      announce(err instanceof Error ? err.message : 'Failed to rebuild index');
    }
  };

  const hasAnyFilter = Boolean(
    searchText || category || yearMonth || hasDoi || hasJournal || downloadedOnly,
  );

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col">
      <Header
        activeSection={section}
        onSelectSection={setSection}
        selectedCount={selectedQueue.length}
        status={status}
        theme={theme}
        systemScheme={systemScheme}
        onChangeTheme={handleThemeChange}
        onRebuildIndex={() => void handleRebuildIndex()}
      />

      <main
        id="main-content"
        className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-5 sm:px-6"
      >
        <h1 className="visually-hidden">
          {section === 'catalogue'
            ? 'Talamasca Library'
            : section === 'map'
              ? 'Cross-Catalogue Semantic Map'
              : section === 'compare'
                ? 'Embedding Model Comparison'
                : 'Sources and Bulk Access'}
        </h1>

        {section === 'catalogue' && (
          <CatalogueRail
            catalogues={catalogues}
            activeCatalogue={activeCatalogue}
            onSelectCatalogue={(next) => {
              setActiveCatalogue(next);
              setUnifiedFacet('');
              setUnifiedPage(1);
            }}
          />
        )}

        {status?.mode === 'indexing' && activeCatalogue === 'arxiv' && (
          <div className="mb-4 rounded-xl border border-info/30 bg-info-soft p-3 text-xs text-info flex flex-wrap items-center justify-between gap-2">
            <span>
              Building local SQLite FTS5 index from{' '}
              <code className="font-mono">{status.filePath}</code> for instant full-text search across all records. You can browse immediately while indexing runs.
            </span>
            <span className="font-mono font-semibold">
              {status.progressPercent}% ({status.indexedCount.toLocaleString('en-US')})
            </span>
            <div className="w-full h-1.5 rounded-full bg-surface overflow-hidden">
              <div
                className="h-full bg-info transition-all duration-300"
                style={{ width: `${status.progressPercent}%` }}
              />
            </div>
          </div>
        )}

        {section === 'catalogue' && activeCatalogue === 'arxiv' ? (
          <div className="grid gap-5 lg:grid-cols-[260px_1fr]">
            <CategorySidebar
              categories={categories}
              selectedCategory={category}
              onSelectCategory={handleSelectCategory}
            />

            <div className="min-w-0 space-y-4">
              <FilterBar
                searchText={searchText}
                onSearchTextChange={setSearchText}
                field={field}
                onFieldChange={(next) => {
                  setField(next);
                  setPage(1);
                }}
                yearMonth={yearMonth}
                onYearMonthChange={(next) => {
                  setYearMonth(next);
                  setPage(1);
                }}
                hasDoi={hasDoi}
                onHasDoiChange={(next) => {
                  setHasDoi(next);
                  setPage(1);
                }}
                hasJournal={hasJournal}
                onHasJournalChange={(next) => {
                  setHasJournal(next);
                  setPage(1);
                }}
                downloadedOnly={downloadedOnly}
                onDownloadedOnlyChange={(next) => {
                  setDownloadedOnly(next);
                  setPage(1);
                }}
                sort={sort}
                onSortChange={(next) => {
                  setSort(next);
                  setPage(1);
                }}
                searchMode={searchMode}
                onSearchModeChange={(next) => {
                  setSearchMode(next);
                  setPage(1);
                }}
                viewMode={viewMode}
                onViewModeChange={setViewMode}
                activeCategory={category}
                onClearCategory={() => handleSelectCategory('')}
                onClearAll={handleClearAll}
                hasAnyFilter={hasAnyFilter}
                isIndexed={status?.mode === 'indexed'}
              />

              {results?.semanticFallbackReason && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning">
                  <span>
                    Falling back to keyword search: {results.semanticFallbackReason}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setSourcesTab('embeddings');
                      setSection('bulk');
                    }}
                  >
                    Configure Embeddings
                  </Button>
                </div>
              )}

              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-destructive/30 bg-destructive-soft p-4 text-sm text-destructive"
                >
                  <IconAlertTriangle className="size-5 shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="space-y-2">
                    <p className="font-medium">Failed to load papers</p>
                    <p className="text-xs opacity-90">{error}</p>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setQueryNonce((n) => n + 1)}
                    >
                      Retry
                    </Button>
                  </div>
                </div>
              )}

              {loading && !results && (
                <div className="grid gap-4 md:grid-cols-2">
                  {Array.from({ length: 6 }).map((_, idx) => (
                    <div
                      key={idx}
                      className="rounded-xl border border-border bg-surface p-4 space-y-3"
                    >
                      <Skeleton className="h-4 w-32" />
                      <Skeleton className="h-5 w-4/5" />
                      <Skeleton className="h-4 w-2/3" />
                      <Skeleton className="h-14 w-full" />
                    </div>
                  ))}
                </div>
              )}

              {!loading && results && results.items.length === 0 && (
                <div className="rounded-xl border border-dashed border-border-strong bg-surface p-10 text-center space-y-3">
                  <div className="mx-auto flex size-11 items-center justify-center rounded-full bg-background-subtle text-muted-foreground">
                    <IconSearch className="size-5" aria-hidden="true" />
                  </div>
                  <h2 className="text-base font-semibold text-foreground">
                    No matching papers found
                  </h2>
                  <p className="text-sm text-muted-foreground max-w-md mx-auto">
                    Try adjusting your search query, field selector, or category filter.
                    {results.partial
                      ? ' Indexing is still in progress so only an initial slice was scanned.'
                      : ''}
                  </p>
                  {hasAnyFilter && (
                    <Button size="sm" variant="secondary" onClick={handleClearAll}>
                      Clear all filters
                    </Button>
                  )}
                </div>
              )}

              {results && results.items.length > 0 && (
                <>
                  <PaginationBar
                    page={results.page}
                    pageSize={results.pageSize}
                    total={results.total}
                    hasMore={results.hasMore}
                    partial={results.partial}
                    queryTimeMs={results.queryTimeMs}
                    onPageChange={setPage}
                    onPageSizeChange={(nextSize) => {
                      setPageSize(nextSize);
                      setPage(1);
                    }}
                  />

                  {viewMode === 'cards' ? (
                    <div
                      className={loading ? 'opacity-65 transition-opacity grid gap-4 xl:grid-cols-2' : 'grid gap-4 xl:grid-cols-2'}
                    >
                      {results.items.map((paper) => (
                        <PaperCard
                          key={paper.id}
                          paper={paper}
                          isSelected={selectedIds.has(paper.id)}
                          passages={results.matchedPassages?.[paper.id]}
                          onToggleSelect={toggleSelectPaper}
                          onInspect={handleInspect}
                          onInspectPassage={handleInspectPassage}
                          onFindSimilar={handleFindSimilarPaper}
                          onSelectCategory={handleSelectCategory}
                        />
                      ))}
                    </div>
                  ) : (
                    <div className={loading ? 'opacity-65 transition-opacity' : ''}>
                      <PaperTable
                        papers={results.items}
                        selectedIds={selectedIds}
                        matchedPassages={results.matchedPassages}
                        onToggleSelect={toggleSelectPaper}
                        onInspect={handleInspect}
                        onInspectPassage={handleInspectPassage}
                        onFindSimilar={handleFindSimilarPaper}
                        onSelectCategory={handleSelectCategory}
                      />
                    </div>
                  )}

                  <PaginationBar
                    page={results.page}
                    pageSize={results.pageSize}
                    total={results.total}
                    hasMore={results.hasMore}
                    partial={results.partial}
                    queryTimeMs={results.queryTimeMs}
                    onPageChange={(next) => {
                      setPage(next);
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    onPageSizeChange={(nextSize) => {
                      setPageSize(nextSize);
                      setPage(1);
                    }}
                  />
                </>
              )}
            </div>
          </div>
        ) : section === 'catalogue' ? (
          <div className="grid gap-5 lg:grid-cols-[240px_1fr]">
            <aside
              aria-label="Catalogue facets"
              className="rounded-xl border border-border bg-surface p-3 shadow-xs lg:sticky lg:top-20 lg:self-start space-y-2"
            >
              <h2 className="text-sm font-semibold text-foreground border-b border-border pb-2">
                {activeCatalogue === 'gutenberg'
                  ? 'Bookshelves'
                  : activeCatalogue === 'personal'
                    ? 'Formats'
                    : 'Facets'}
              </h2>
              <div className="space-y-1 max-h-[60vh] overflow-y-auto">
                <button
                  type="button"
                  onClick={() => {
                    setUnifiedFacet('');
                    setUnifiedPage(1);
                  }}
                  className={
                    !unifiedFacet
                      ? 'flex w-full items-center justify-between rounded-md bg-primary-soft px-2.5 py-1.5 text-xs font-semibold text-primary cursor-pointer'
                      : 'flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-xs text-foreground hover:bg-surface-hover cursor-pointer'
                  }
                >
                  <span>All</span>
                </button>
                {unifiedFacets.map((f) => (
                  <button
                    key={f.value}
                    type="button"
                    onClick={() => {
                      setUnifiedFacet(unifiedFacet === f.value ? '' : f.value);
                      setUnifiedPage(1);
                    }}
                    className={
                      unifiedFacet === f.value
                        ? 'flex w-full items-center justify-between gap-2 rounded-md bg-primary-soft px-2.5 py-1.5 text-left text-xs font-semibold text-primary cursor-pointer'
                        : 'flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-surface-hover cursor-pointer'
                    }
                  >
                    <span className="truncate">{f.label}</span>
                    {f.count !== null && (
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {f.count.toLocaleString('en-US')}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </aside>

            <div className="min-w-0 space-y-4">
              <div className="rounded-xl border border-border bg-surface p-3.5 shadow-xs space-y-2.5">
                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="relative flex-1 min-w-[220px]">
                    <IconSearch
                      className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <Input
                      type="search"
                      value={unifiedQueryText}
                      onChange={(e) => setUnifiedQueryText(e.target.value)}
                      placeholder="Search titles, authors, or qualifiers (source:gutenberg, format:epub,md, lang:en)..."
                      aria-label="Search library"
                      className="pl-9 pr-8"
                    />
                    {unifiedQueryText && (
                      <button
                        type="button"
                        onClick={() => setUnifiedQueryText('')}
                        aria-label="Clear library search"
                        className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground cursor-pointer"
                      >
                        <IconX className="size-4" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <label
                      htmlFor="unified-sort-order"
                      className="text-xs font-medium text-muted-foreground whitespace-nowrap"
                    >
                      Sort
                    </label>
                    <select
                      id="unified-sort-order"
                      value={unifiedSort}
                      onChange={(e) => {
                        setUnifiedSort(e.target.value as PaperSortOrder);
                        setUnifiedPage(1);
                      }}
                      className="h-9 rounded-md border border-border-strong bg-surface px-2.5 text-xs text-foreground cursor-pointer"
                    >
                      <option value="newest">Latest</option>
                      <option value="oldest">Oldest</option>
                      <option value="relevance">Relevance</option>
                    </select>
                  </div>
                  <div
                    role="group"
                    aria-label="Library search mode"
                    className="inline-flex items-center rounded-md border border-border bg-background-subtle p-0.5"
                  >
                    {(['keyword', 'hybrid', 'semantic'] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => {
                          setUnifiedSearchMode(m);
                          setUnifiedPage(1);
                        }}
                        aria-pressed={unifiedSearchMode === m}
                        className={
                          unifiedSearchMode === m
                            ? 'rounded bg-primary-soft px-2 py-1 text-xs font-semibold capitalize text-primary cursor-pointer'
                            : 'rounded px-2 py-1 text-xs font-medium capitalize text-muted-foreground hover:text-foreground cursor-pointer'
                        }
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      checked={unifiedDownloadedOnly}
                      onChange={(e) => {
                        setUnifiedDownloadedOnly(e.target.checked);
                        setUnifiedPage(1);
                      }}
                    />
                    <span>Local only</span>
                  </label>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setSection('bulk')}
                  >
                    Manage sources
                  </Button>
                </div>
                {(parsedUnifiedQuery.tokens.length > 0 || unifiedFacet) && (
                  <div
                    aria-label="Active library qualifiers"
                    className="flex flex-wrap items-center gap-1.5"
                  >
                    {parsedUnifiedQuery.tokens.map((tok, idx) => (
                      <button
                        key={`${tok.start}-${tok.raw}-${idx}`}
                        type="button"
                        onClick={() =>
                          setUnifiedQueryText(removeQualifierToken(unifiedQueryText, tok))
                        }
                        aria-label={`Remove qualifier ${tok.raw}`}
                        className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary-soft px-2.5 py-0.5 font-mono text-[11px] font-medium text-primary hover:opacity-85 cursor-pointer"
                      >
                        <span>{tok.raw}</span>
                        <IconX className="size-3" aria-hidden="true" />
                      </button>
                    ))}
                    {unifiedFacet && (
                      <button
                        type="button"
                        onClick={() => {
                          setUnifiedFacet('');
                          setUnifiedPage(1);
                        }}
                        aria-label={`Remove facet filter ${unifiedFacet}`}
                        className="inline-flex items-center gap-1 rounded-full border border-border-strong bg-background-subtle px-2.5 py-0.5 text-[11px] font-medium text-foreground hover:opacity-85 cursor-pointer"
                      >
                        <span>{unifiedFacet}</span>
                        <IconX className="size-3" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                )}
              </div>

              {unifiedResults?.semanticFallbackReason && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning">
                  <span>
                    Falling back to keyword search: {unifiedResults.semanticFallbackReason}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setSourcesTab('embeddings');
                      setSection('bulk');
                    }}
                  >
                    Configure Embeddings
                  </Button>
                </div>
              )}

              {unifiedError && (
                <div
                  role="alert"
                  className="rounded-xl border border-destructive/30 bg-destructive-soft p-4 text-sm text-destructive"
                >
                  {unifiedError}
                </div>
              )}

              {!unifiedLoading && unifiedResults && unifiedResults.items.length === 0 && (
                <div className="rounded-xl border border-dashed border-border-strong bg-surface p-10 text-center space-y-3">
                  <h2 className="text-base font-semibold text-foreground">
                    No matching items found
                  </h2>
                  <p className="text-sm text-muted-foreground max-w-md mx-auto">
                    {activeCatalogue === 'gutenberg'
                      ? 'Sync the Project Gutenberg catalog in Sources & Bulk to browse public-domain books.'
                      : activeCatalogue === 'personal'
                        ? 'Add a local folder in Sources & Bulk to index your PDF, EPUB, Markdown, and TXT files.'
                        : 'Try adjusting your query or adding more catalogues in Sources & Bulk.'}
                  </p>
                  <Button size="sm" onClick={() => setSection('bulk')}>
                    Open Sources &amp; Bulk
                  </Button>
                </div>
              )}

              {unifiedResults && unifiedResults.items.length > 0 && (
                <>
                  <PaginationBar
                    page={unifiedResults.page}
                    pageSize={unifiedResults.pageSize}
                    total={unifiedResults.total}
                    hasMore={unifiedResults.hasMore}
                    partial={false}
                    queryTimeMs={unifiedResults.queryTimeMs}
                    onPageChange={setUnifiedPage}
                    onPageSizeChange={(nextSize) => {
                      setUnifiedPageSize(nextSize);
                      setUnifiedPage(1);
                    }}
                  />
                  <div className={unifiedLoading ? 'opacity-65 grid gap-4 xl:grid-cols-2' : 'grid gap-4 xl:grid-cols-2'}>
                    {unifiedResults.items.map((item) => (
                      <LibraryItemCard
                        key={item.canonicalId}
                        item={item}
                        passages={unifiedResults.matchedPassages?.[item.canonicalId]}
                        onOpen={(selected) => {
                          if (selected.catalogueId === 'arxiv' && selected.metadata?.paper) {
                            handleInspect(selected.metadata.paper as ArxivPaper, 'split');
                          } else {
                            setDocInitialSection(1);
                            setDocHighlightQuery(debouncedUnifiedQuery.trim() || undefined);
                            setActiveLibraryItem(selected);
                          }
                        }}
                        onInspectPassage={(selected, passage) => {
                          if (selected.catalogueId === 'arxiv' && selected.metadata?.paper) {
                            handleInspectPassage(selected.metadata.paper as ArxivPaper, passage);
                          } else {
                            setDocInitialSection(passage.pageNum);
                            setDocHighlightQuery(debouncedUnifiedQuery.trim() || passage.matchedTerms.join(' '));
                            setActiveLibraryItem(selected);
                          }
                        }}
                        onFindSimilar={handleFindSimilarItem}
                        onSelectTag={(tag) => {
                          setUnifiedFacet(tag);
                          setUnifiedPage(1);
                        }}
                      />
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>
        ) : section === 'map' ? (
          <SemanticMap
            onOpenItem={(item) => void handleOpenLibraryItem(item)}
            onFindSimilar={handleFindSimilarItem}
            onConfigureEmbeddings={openEmbeddingsSettings}
          />
        ) : section === 'compare' ? (
          <ModelComparisonPanel
            onOpenItem={(item, pageNum) => void handleOpenLibraryItem(item, pageNum)}
            onFindSimilar={handleFindSimilarItem}
            onConfigureEmbeddings={openEmbeddingsSettings}
          />
        ) : (
          <SourcesPanel
            catalogues={catalogues}
            selectedPapers={selectedQueue}
            activeTab={sourcesTab}
            onTabChange={setSourcesTab}
            onRemovePaper={(id) => {
              setSelectedQueue((prev) => prev.filter((p) => p.id !== id));
              announce(`Removed ${id} from bulk queue`);
            }}
            onClearSelection={() => {
              setSelectedQueue([]);
              announce('Cleared bulk download queue');
            }}
            onCataloguesChanged={() => {
              void loadCatalogues();
              setUnifiedNonce((n) => n + 1);
            }}
            onNotify={announce}
          />
        )}
      </main>

      <footer className="border-t border-border bg-surface py-4 text-center text-xs text-muted-foreground">
        <strong>Talamasca Library</strong> — Local multi-catalogue research client (arXiv, Project Gutenberg &amp; Personal Library)
      </footer>

      <DocumentReaderDialog
        item={activeLibraryItem}
        initialSection={docInitialSection}
        highlightQuery={docHighlightQuery}
        onClose={() => setActiveLibraryItem(null)}
        onNotify={announce}
        onDownloaded={(updated) => {
          setActiveLibraryItem((prev) =>
            prev && prev.canonicalId === updated.canonicalId ? updated : prev,
          );
          void loadCatalogues();
          setUnifiedNonce((n) => n + 1);
        }}
        onFindSimilar={handleFindSimilarItem}
      />

      <PaperDetailDialog
        paper={activePaper}
        initialLayout={dialogLayout}
        initialPage={dialogInitialPage}
        initialVersion={dialogInitialVersion}
        highlightQuery={dialogHighlightQuery}
        isSelected={activePaper ? selectedIds.has(activePaper.id) : false}
        onToggleSelect={toggleSelectPaper}
        onSelectCategory={handleSelectCategory}
        onClose={() => {
          setActivePaper(null);
          setDialogInitialPage(undefined);
          setDialogInitialVersion(undefined);
          setDialogHighlightQuery(undefined);
        }}
        onNotify={announce}
        onDownloaded={() => {
          if (downloadedOnly) {
            setQueryNonce((n) => n + 1);
          }
          void loadCatalogues();
          setUnifiedNonce((n) => n + 1);
        }}
        onFindSimilar={handleFindSimilarPaper}
      />

      <SimilarItemsDialog
        source={similarSource}
        onClose={() => setSimilarSource(null)}
        onOpenItem={(item, pageNum) => void handleOpenLibraryItem(item, pageNum)}
        onHopSimilar={handleFindSimilarItem}
        onConfigureEmbeddings={openEmbeddingsSettings}
      />

      {/* Centralized polite live region */}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="visually-hidden"
      >
        {announcement}
      </div>
    </div>
  );
}

export default App;
