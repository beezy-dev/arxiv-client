import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {
  IconAlertTriangle,
  IconLayoutGrid,
  IconLayoutSidebarRight,
  IconLayoutSidebarRightCollapse,
  IconList,
  IconMenu2,
  IconSearch,
  IconX,
} from '@tabler/icons-react';
import type {
  ArxivPaper,
  ArxivSettings,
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
  fetchLibraryItem,
  fetchLibraryItems,
  fetchPaperById,
  fetchPapers,
  fetchSemanticStatus,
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
import { Sidebar, type AppSection } from '@/components/Sidebar';
import { ArxivSetupCard } from '@/components/ArxivSetupCard';
import { CommandPalette, type PaletteCommand } from '@/components/CommandPalette';
import {
  buildRoute,
  parseRoute,
  routeHistoryKey,
  type OpenRef,
  type RouteState,
} from '@/lib/router';
import { loadUiState, saveUiState } from '@/lib/ui-state';
import {
  ContextPanel,
  type ContextFocusItem,
  type ContextPanelTab,
} from '@/components/ContextPanel';
import { FilterBar, type ViewMode } from '@/components/FilterBar';
import { CategorySidebar } from '@/components/CategorySidebar';
import { PaperCard } from '@/components/PaperCard';
import { PaperTable } from '@/components/PaperTable';
import { PaginationBar } from '@/components/PaginationBar';
import {
  PaperDetailDialog,
  type DialogLayoutMode,
} from '@/components/PaperDetailDialog';
import { type ActiveCatalogue } from '@/components/CatalogueRail';
import { BulkQueueTray } from '@/components/BulkQueueTray';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { ToastStack, type ToastItem } from '@/components/ToastStack';
import { getCategoryLabel } from '@/lib/arxiv';
import { LibraryItemCard } from '@/components/LibraryItemCard';
import { LibraryItemTable } from '@/components/LibraryItemTable';
import { DocumentReaderDialog } from '@/components/DocumentReaderDialog';
import { SettingsPanel, type SettingsTab } from '@/components/SourcesPanel';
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
  const [initialRoute] = useState(() =>
    parseRoute(window.location.pathname, window.location.search),
  );
  const [initialUi] = useState(() => loadUiState());
  const initialIsArxiv = initialRoute.catalogue === 'arxiv';
  const [section, setSection] = useState<AppSection>(initialRoute.section);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>(initialRoute.settingsTab);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(initialUi.contextOpen);
  const [contextTab, setContextTab] = useState<ContextPanelTab>(initialUi.contextTab);
  const [contextWidth, setContextWidth] = useState(initialUi.contextWidth);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(initialUi.sidebarCollapsed);
  const [helpTopic, setHelpTopic] = useState<SettingsTab>(initialRoute.settingsTab);
  const [contextItem, setContextItem] = useState<ContextFocusItem | null>(null);
  const [theme, setTheme] = useState<ThemePreference>(() =>
    getStoredThemePreference(),
  );
  const [systemScheme, setSystemScheme] = useState<'light' | 'dark'>(() =>
    getSystemColorScheme(),
  );

  // Server status & categories
  const [status, setStatus] = useState<IndexStatus | null>(null);
  const [semanticReady, setSemanticReady] = useState<boolean | undefined>(undefined);
  const [categories, setCategories] = useState<CategoryCount[]>([]);
  const prevModeRef = useRef<IndexStatus['mode'] | null>(null);

  // Query state
  const [searchText, setSearchText] = useState(initialIsArxiv ? initialRoute.q : '');
  const [debouncedQuery, setDebouncedQuery] = useState(initialIsArxiv ? initialRoute.q : '');
  const [field, setField] = useState<PaperSearchField>('all');
  const [category, setCategory] = useState(initialRoute.category);
  const [yearMonth, setYearMonth] = useState('');
  const [hasDoi, setHasDoi] = useState(false);
  const [hasJournal, setHasJournal] = useState(false);
  const [downloadedOnly, setDownloadedOnly] = useState(false);
  const [sort, setSort] = useState<PaperSortOrder>('newest');
  const [searchMode, setSearchMode] = useState<SearchMode>('keyword');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [viewMode, setViewMode] = useState<ViewMode>('table');
  const [queryNonce, setQueryNonce] = useState(0);

  // Results state
  const [results, setResults] = useState<PaginatedPapersResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Multi-catalogue state
  const [activeCatalogue, setActiveCatalogue] = useState<ActiveCatalogue>(initialRoute.catalogue);
  const [catalogues, setCatalogues] = useState<CatalogueSummary[]>([]);
  const [unifiedFacets, setUnifiedFacets] = useState<CatalogueFacet[]>([]);
  const [unifiedFacet, setUnifiedFacet] = useState('');
  const [unifiedResults, setUnifiedResults] = useState<PaginatedLibraryResponse | null>(null);
  const [unifiedLoading, setUnifiedLoading] = useState(false);
  const [unifiedError, setUnifiedError] = useState<string | null>(null);
  const [unifiedQueryText, setUnifiedQueryText] = useState(initialIsArxiv ? '' : initialRoute.q);
  const [debouncedUnifiedQuery, setDebouncedUnifiedQuery] = useState(
    initialIsArxiv ? '' : initialRoute.q,
  );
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

  // Live polite announcements + visible toasts (U12)
  const [announcement, setAnnouncement] = useState('');
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastIdRef = useRef(0);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const announceQuiet = useCallback((message: string) => {
    setAnnouncement('');
    window.setTimeout(() => setAnnouncement(message), 20);
  }, []);

  const announce = useCallback(
    (message: string) => {
      announceQuiet(message);
      const id = ++toastIdRef.current;
      setToasts((prev) => [...prev.slice(-3), { id, message }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 3500);
    },
    [announceQuiet],
  );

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

  // Check semantic readiness for sidebar Setup cues (U10)
  const loadSemanticReady = useCallback(async () => {
    try {
      const s = await fetchSemanticStatus();
      setSemanticReady(
        Boolean(s.activeModelInstalled && (s.activeVectorStats?.activeVectors ?? 0) > 0),
      );
    } catch {
      // ignore if semantic service unavailable
    }
  }, []);

  useEffect(() => {
    void loadSemanticReady();
  }, [loadSemanticReady, section]);

  useEffect(() => {
    if (activeCatalogue === 'arxiv') return;
    const controller = new AbortController();
    const limit = activeCatalogue === 'all' ? 100 : 40;
    fetchCatalogueFacets(activeCatalogue, limit, controller.signal)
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
        announceQuiet(`Catalogue updated: ${countLabel}.`);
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
    announceQuiet,
  ]);

  // Global keyboard shortcuts: Ctrl/Cmd+K opens the command palette, "/" focuses library search,
  // Escape closes the context panel / mobile nav (never while a modal dialog is open).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen(true);
        return;
      }
      if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const target = event.target as HTMLElement | null;
        const tag = target?.tagName;
        const typing =
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          target?.isContentEditable === true;
        if (typing || document.querySelector('dialog[open]')) return;
        const searchInput = document.querySelector<HTMLInputElement>(
          '#main-content input[type="search"]',
        );
        if (searchInput) {
          event.preventDefault();
          searchInput.focus();
        }
        return;
      }
      if (event.key === 'Escape') {
        if (document.querySelector('dialog[open]')) {
          return;
        }
        if (mobileNavOpen) {
          setMobileNavOpen(false);
          return;
        }
        if (contextOpen) {
          setContextOpen(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [contextOpen, mobileNavOpen]);

  // Persist panel state (open / tab / width / sidebar collapse)
  useEffect(() => {
    saveUiState({ contextOpen, contextTab, contextWidth, sidebarCollapsed });
  }, [contextOpen, contextTab, contextWidth, sidebarCollapsed]);

  // URL <-> state synchronisation (deep links, back/forward, refresh)
  const readerRef: OpenRef | null = activePaper
    ? { catalogueId: 'arxiv', itemId: activePaper.id }
    : activeLibraryItem
      ? { catalogueId: activeLibraryItem.catalogueId, itemId: activeLibraryItem.id }
      : null;
  const readerCatalogue = readerRef?.catalogueId ?? null;
  const readerItemId = readerRef?.itemId ?? null;
  const currentRoute = useMemo<RouteState>(
    () => ({
      section,
      catalogue: activeCatalogue,
      settingsTab,
      q: activeCatalogue === 'arxiv' ? searchText : unifiedQueryText,
      category,
      open:
        readerCatalogue && readerItemId
          ? { catalogueId: readerCatalogue, itemId: readerItemId }
          : null,
    }),
    [
      section,
      activeCatalogue,
      settingsTab,
      searchText,
      unifiedQueryText,
      category,
      readerCatalogue,
      readerItemId,
    ],
  );
  const lastHistoryKeyRef = useRef<string | null>(null);
  const replaceNextRef = useRef(true);

  useEffect(() => {
    const target = buildRoute(currentRoute);
    const key = routeHistoryKey(currentRoute);
    const current = window.location.pathname + window.location.search;
    if (target === current) {
      lastHistoryKeyRef.current = key;
      replaceNextRef.current = false;
      return;
    }
    const replace = replaceNextRef.current || key === lastHistoryKeyRef.current;
    replaceNextRef.current = false;
    lastHistoryKeyRef.current = key;
    if (replace) {
      window.history.replaceState(null, '', target);
    } else {
      window.history.pushState(null, '', target);
    }
  }, [currentRoute]);

  const openFromRef = useCallback(
    async (ref: OpenRef) => {
      try {
        if (ref.catalogueId === 'arxiv') {
          const paper = await fetchPaperById(ref.itemId);
          setContextItem({ kind: 'paper', paper });
          setActiveLibraryItem(null);
          setDialogLayout('split');
          setDialogInitialPage(undefined);
          setDialogInitialVersion(undefined);
          setDialogHighlightQuery(undefined);
          setActivePaper(paper);
          return;
        }
        const item = await fetchLibraryItem(ref.catalogueId, ref.itemId);
        setContextItem({ kind: 'library', item });
        setActivePaper(null);
        setDocInitialSection(1);
        setDocHighlightQuery(undefined);
        setActiveLibraryItem(item);
      } catch {
        announce(`Could not open ${ref.catalogueId}:${ref.itemId}`);
      }
    },
    [announce],
  );

  // Restore a reader from a deep link on first load
  useEffect(() => {
    if (initialRoute.open) {
      void openFromRef(initialRoute.open);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onPopState = () => {
      const next = parseRoute(window.location.pathname, window.location.search);
      replaceNextRef.current = true;
      setSection(next.section);
      setActiveCatalogue(next.catalogue);
      setSettingsTab(next.settingsTab);
      setHelpTopic(next.settingsTab);
      setCategory(next.category);
      setPage(1);
      if (next.catalogue === 'arxiv') {
        setSearchText(next.q);
        setDebouncedQuery(next.q);
      } else {
        setUnifiedQueryText(next.q);
        setDebouncedUnifiedQuery(next.q);
      }
      if (next.open) {
        void openFromRef(next.open);
      } else {
        setActivePaper(null);
        setActiveLibraryItem(null);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [openFromRef]);

  // Document title reflects current section/paper
  useEffect(() => {
    if (activePaper) {
      document.title = `${activePaper.id} | Talamasca Library`;
    } else if (activeLibraryItem) {
      document.title = `${activeLibraryItem.title} | Talamasca Library`;
    } else if (section === 'settings') {
      document.title = 'Settings | Talamasca Library';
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
      setContextItem({ kind: 'paper', paper });
      setActiveLibraryItem(null);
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
      setContextItem({ kind: 'paper', paper });
      setActiveLibraryItem(null);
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

  const closeReader = useCallback(() => {
    setActivePaper(null);
    setActiveLibraryItem(null);
    setDialogInitialPage(undefined);
    setDialogInitialVersion(undefined);
    setDialogHighlightQuery(undefined);
  }, []);

  const navigateToSection = useCallback(
    (next: AppSection) => {
      closeReader();
      setSection(next);
    },
    [closeReader],
  );

  const navigateToCatalogue = useCallback(
    (next: ActiveCatalogue) => {
      closeReader();
      setActiveCatalogue(next);
      setUnifiedFacet('');
      setUnifiedPage(1);
      setSection('catalogue');
    },
    [closeReader],
  );

  const openSettingsTab = useCallback(
    (tab: SettingsTab) => {
      closeReader();
      setSettingsTab(tab);
      setHelpTopic(tab);
      setSection('settings');
    },
    [closeReader],
  );

  const openEmbeddingsSettings = useCallback(() => {
    openSettingsTab('embeddings');
  }, [openSettingsTab]);

  const handleOpenHelp = useCallback((topic: SettingsTab) => {
    setHelpTopic(topic);
    setContextTab('help');
    setContextOpen(true);
  }, []);

  const handleArxivSettingsChanged = useCallback(
    (updated: ArxivSettings) => {
      setStatus(updated.indexStatus);
      prevModeRef.current = updated.indexStatus.mode;
      void loadCategories();
      void loadCatalogues();
      setQueryNonce((n) => n + 1);
      setUnifiedNonce((n) => n + 1);
    },
    [loadCategories, loadCatalogues],
  );

  const handleFindSimilarPaper = useCallback((paper: ArxivPaper) => {
    setContextItem({ kind: 'paper', paper });
    setSimilarSource({
      catalogueId: 'arxiv',
      itemId: paper.id,
      title: paper.title.replace(/\s+/g, ' ').trim(),
    });
  }, []);

  const handleFindSimilarItem = useCallback((item: LibraryItem) => {
    setContextItem({ kind: 'library', item });
    setSimilarSource({
      catalogueId: item.catalogueId,
      itemId: item.id,
      title: item.title,
    });
  }, []);

  const handleOpenLibraryItem = useCallback(
    async (item: LibraryItem, pageNum?: number, highlightQuery?: string) => {
      if (item.catalogueId === 'arxiv') {
        const embeddedPaper = item.metadata?.paper as ArxivPaper | undefined;
        const paper = embeddedPaper ?? (await fetchPaperById(item.id).catch(() => null));
        if (paper) {
          setContextItem({ kind: 'paper', paper });
          setActiveLibraryItem(null);
          setDialogLayout('split');
          setDialogInitialPage(pageNum);
          setDialogInitialVersion(undefined);
          setDialogHighlightQuery(highlightQuery);
          setActivePaper(paper);
          return;
        }
      }
      setContextItem({ kind: 'library', item });
      setActivePaper(null);
      setDocInitialSection(pageNum ?? 1);
      setDocHighlightQuery(highlightQuery);
      setActiveLibraryItem(item);
    },
    [],
  );

  const handleInspectContextPassage = useCallback(
    async (passage: PassageMatch, q: string) => {
      if (passage.catalogueId === 'arxiv') {
        const paper = await fetchPaperById(passage.itemId).catch(() => null);
        if (paper) {
          setContextItem({ kind: 'paper', paper });
          setActiveLibraryItem(null);
          setDialogLayout('split');
          setDialogInitialPage(passage.pageNum);
          setDialogInitialVersion(passage.version);
          setDialogHighlightQuery(q || passage.matchedTerms.join(' ') || undefined);
          setActivePaper(paper);
          return;
        }
      }
      const res = await fetchLibraryItems({
        q: passage.itemId,
        sources: [passage.catalogueId],
        pageSize: 5,
      }).catch(() => null);
      const match = res?.items.find((it) => it.id === passage.itemId);
      if (match) {
        await handleOpenLibraryItem(match, passage.pageNum, q || passage.matchedTerms.join(' '));
      } else {
        announce(`Could not open ${passage.catalogueId}:${passage.itemId}`);
      }
    },
    [announce, handleOpenLibraryItem],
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

  const sectionLabel =
    section === 'catalogue'
      ? 'Library'
      : section === 'map'
        ? 'Semantic Map'
        : section === 'compare'
          ? 'Compare'
          : 'Settings';

  const snapshotMissing = Boolean(status?.error && /not found/i.test(status.error));
  const readerOpen = Boolean(activePaper || activeLibraryItem);

  const readerNode = activePaper ? (
    <PaperDetailDialog
      variant="inline"
      paper={activePaper}
      initialLayout={dialogLayout}
      initialPage={dialogInitialPage}
      initialVersion={dialogInitialVersion}
      highlightQuery={dialogHighlightQuery}
      isSelected={selectedIds.has(activePaper.id)}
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
  ) : activeLibraryItem ? (
    <DocumentReaderDialog
      variant="inline"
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
  ) : null;

  const paletteCommands: PaletteCommand[] = [
    { id: 'go-library', label: 'Go to Library', keywords: 'browse catalogue papers books', run: () => navigateToSection('catalogue') },
    { id: 'go-map', label: 'Go to Semantic Map', keywords: 'umap embeddings visualize', run: () => navigateToSection('map') },
    { id: 'go-compare', label: 'Go to Compare', keywords: 'models comparison', run: () => navigateToSection('compare') },
    { id: 'go-settings', label: 'Go to Settings', keywords: 'preferences configure', run: () => navigateToSection('settings') },
    { id: 'cat-all', label: 'Library: All catalogues', run: () => navigateToCatalogue('all') },
    { id: 'cat-arxiv', label: 'Library: arXiv', run: () => navigateToCatalogue('arxiv') },
    { id: 'cat-gutenberg', label: 'Library: Project Gutenberg', keywords: 'books', run: () => navigateToCatalogue('gutenberg') },
    { id: 'cat-personal', label: 'Library: Personal', keywords: 'notes folders', run: () => navigateToCatalogue('personal') },
    { id: 'set-arxiv', label: 'Settings: arXiv & Bulk (GCS)', hint: 'JSON snapshot path, Kaggle link, gsutil commands', keywords: 'metadata json kaggle gsutil download queue bulk', run: () => openSettingsTab('arxiv') },
    { id: 'set-gutenberg', label: 'Settings: Project Gutenberg', run: () => openSettingsTab('gutenberg') },
    { id: 'set-personal', label: 'Settings: Personal folders', run: () => openSettingsTab('personal') },
    { id: 'set-embeddings', label: 'Settings: Embeddings', keywords: 'models semantic onnx', run: () => openSettingsTab('embeddings') },
    { id: 'help', label: 'Open Settings Help', run: () => handleOpenHelp(section === 'settings' ? settingsTab : 'arxiv') },
    { id: 'toggle-panel', label: contextOpen ? 'Close context panel' : 'Open context panel', run: () => setContextOpen((v) => !v) },
    { id: 'reindex', label: 'Re-index arXiv snapshot', keywords: 'rebuild sqlite', run: () => void handleRebuildIndex() },
    { id: 'theme-system', label: 'Theme: System', run: () => handleThemeChange('system') },
    { id: 'theme-light', label: 'Theme: Light', run: () => handleThemeChange('light') },
    { id: 'theme-dark', label: 'Theme: Dark', run: () => handleThemeChange('dark') },
  ];

  return (
    <div className="workspace-shell bg-background text-foreground">
      <div
        className={
          contextOpen ? 'workspace-grid has-context-panel' : 'workspace-grid'
        }
        style={
          {
            '--sidebar-width': sidebarCollapsed ? '64px' : '244px',
            '--context-width': `${contextWidth}px`,
          } as CSSProperties
        }
      >
        {/* Panel 1: Left Navigation Sidebar */}
        <Sidebar
          activeSection={section}
          onSelectSection={navigateToSection}
          catalogues={catalogues}
          activeCatalogue={activeCatalogue}
          onSelectCatalogue={navigateToCatalogue}
          semanticReady={semanticReady}
          status={status}
          theme={theme}
          systemScheme={systemScheme}
          onChangeTheme={handleThemeChange}
          onRebuildIndex={() => void handleRebuildIndex()}
          onOpenCommandPalette={() => setPaletteOpen(true)}
          onOpenSettingsHelp={() => handleOpenHelp(section === 'settings' ? settingsTab : 'arxiv')}
          onSetupArxiv={() => openSettingsTab('arxiv')}
          collapsed={sidebarCollapsed}
          onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
          mobileOpen={mobileNavOpen}
          onCloseMobile={() => setMobileNavOpen(false)}
        />

        {/* Panel 2: Center Main Workspace */}
        <div className="flex min-w-0 min-h-0 flex-col bg-background">
          <header className="flex items-center justify-between gap-2 border-b border-border bg-surface px-3 py-2 sm:px-4 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => setMobileNavOpen(true)}
                aria-label="Open navigation menu"
                aria-expanded={mobileNavOpen}
                className="inline-flex size-8 items-center justify-center rounded-md border border-border bg-background-subtle text-foreground hover:border-primary lg:hidden cursor-pointer shrink-0"
              >
                <IconMenu2 className="size-4" aria-hidden="true" />
              </button>
              <span className="text-sm font-semibold text-foreground truncate">
                {sectionLabel}
                {section === 'catalogue' && (
                  <span className="ml-1.5 font-normal text-muted-foreground hidden sm:inline">
                    / {activeCatalogue}
                  </span>
                )}
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <Button
                size="sm"
                variant={contextOpen ? 'soft' : 'outline'}
                aria-expanded={contextOpen}
                aria-controls="context-panel"
                onClick={() => setContextOpen((v) => !v)}
              >
                {contextOpen ? (
                  <IconLayoutSidebarRightCollapse className="size-4" aria-hidden="true" />
                ) : (
                  <IconLayoutSidebarRight className="size-4" aria-hidden="true" />
                )}
                <span className="hidden sm:inline">
                  {contextOpen ? 'Close panel' : 'Context'}
                </span>
              </Button>
            </div>
          </header>

          <main
            id="main-content"
            className="panel-scroll workspace-main-container flex-1 min-h-0 min-w-0 px-4 py-4 sm:px-5"
          >
            <h1 className="visually-hidden">
              {section === 'catalogue'
                ? 'Talamasca Library'
                : section === 'map'
                  ? 'Cross-Catalogue Semantic Map'
                  : section === 'compare'
                    ? 'Embedding Model Comparison'
                    : 'Settings'}
            </h1>

            {readerOpen && (
              <div className="h-full">
                <ErrorBoundary
                  resetKey={readerRef ? `${readerRef.catalogueId}:${readerRef.itemId}` : null}
                  onBack={() => {
                    setActivePaper(null);
                    setActiveLibraryItem(null);
                  }}
                >
                  {readerNode}
                </ErrorBoundary>
              </div>
            )}

            <div hidden={readerOpen} className="space-y-4">
            {section === 'catalogue' && selectedQueue.length > 0 && (
              <BulkQueueTray
                papers={selectedQueue}
                onInspect={(paper) => handleInspect(paper, 'split')}
                onRemove={(id) => {
                  setSelectedQueue((prev) => prev.filter((p) => p.id !== id));
                  announce(`Removed ${id} from bulk queue`);
                }}
                onClear={() => {
                  setSelectedQueue([]);
                  announce('Cleared bulk download queue');
                }}
                onOpenGcsSettings={() => openSettingsTab('arxiv')}
              />
            )}

            {status?.mode === 'indexing' && activeCatalogue === 'arxiv' && (
              <div className="mb-4 rounded-md border border-primary/40 bg-info-soft p-3 text-xs text-info flex flex-wrap items-center justify-between gap-2">
                <span>
                  Building local SQLite FTS5 index from{' '}
                  <code className="font-mono">{status.filePath}</code> for instant full-text search across all records. You can browse immediately while indexing runs.
                </span>
                <span className="font-mono font-semibold">
                  {status.progressPercent}% ({status.indexedCount.toLocaleString('en-US')})
                </span>
                <div className="w-full h-1.5 rounded-full bg-surface overflow-hidden">
                  <div
                    className="h-full bg-primary transition-all duration-300"
                    style={{ width: `${status.progressPercent}%` }}
                  />
                </div>
              </div>
            )}

            {section === 'catalogue' && activeCatalogue === 'arxiv' && snapshotMissing ? (
              <ArxivSetupCard
                onSaved={handleArxivSettingsChanged}
                onNotify={announce}
              />
            ) : section === 'catalogue' && activeCatalogue === 'arxiv' ? (
              <div className="grid gap-4 @4xl:grid-cols-[236px_1fr]">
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
                    onClick={() => openSettingsTab('embeddings')}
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
                      className={loading ? 'opacity-65 transition-opacity grid gap-4 @3xl:grid-cols-2' : 'grid gap-4 @3xl:grid-cols-2'}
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
          <div className="grid gap-4 @4xl:grid-cols-[224px_1fr]">
            <aside
              aria-label="Catalogue categories"
              className="rounded-md border border-border bg-surface p-3 @4xl:sticky @4xl:top-4 @4xl:self-start space-y-2"
            >
              <h2 className="text-sm font-normal text-foreground border-b border-border pb-2">
                {activeCatalogue === 'gutenberg'
                  ? 'Bookshelves'
                  : activeCatalogue === 'personal'
                    ? 'Formats'
                    : 'Categories'}
              </h2>
              <div className="space-y-1 max-h-[65vh] overflow-y-auto pr-1">
                <button
                  type="button"
                  onClick={() => {
                    setUnifiedFacet('');
                    setUnifiedPage(1);
                  }}
                  className={
                    !unifiedFacet
                      ? 'flex w-full items-center justify-between rounded-md bg-primary-soft px-2.5 py-1.5 text-left text-xs font-normal text-primary cursor-pointer min-h-8'
                      : 'flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs font-normal text-foreground hover:bg-surface-hover cursor-pointer min-h-8'
                  }
                >
                  <span>All</span>
                </button>
                {unifiedFacets.map((f) => {
                  const fullLabel =
                    getCategoryLabel(f.value) !== f.value
                      ? getCategoryLabel(f.value)
                      : f.label;
                  return (
                  <button
                    key={f.value}
                    type="button"
                    onClick={() => {
                      setUnifiedFacet(unifiedFacet === f.value ? '' : f.value);
                      setUnifiedPage(1);
                    }}
                    title={fullLabel !== f.value ? `${fullLabel} (${f.value})` : fullLabel}
                    className={
                      unifiedFacet === f.value
                        ? 'flex w-full items-center justify-between gap-2 rounded-md bg-primary-soft px-2.5 py-1.5 text-left text-xs font-normal text-primary cursor-pointer min-h-8'
                        : 'flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-normal text-foreground hover:bg-surface-hover cursor-pointer min-h-8'
                    }
                  >
                    <span className="truncate font-normal">{fullLabel}</span>
                    {f.count !== null && (
                      <span className="shrink-0 font-mono text-[11px] font-normal text-muted-foreground">
                        {f.count.toLocaleString('en-US')}
                      </span>
                    )}
                  </button>
                  );
                })}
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
                  <div
                    role="group"
                    aria-label="Library result view mode"
                    className="inline-flex items-center rounded-md border border-border bg-background-subtle p-0.5"
                  >
                    <button
                      type="button"
                      onClick={() => setViewMode('cards')}
                      aria-pressed={viewMode === 'cards'}
                      aria-label="Card view"
                      className={
                        viewMode === 'cards'
                          ? 'inline-flex items-center gap-1 rounded bg-surface px-2 py-1 text-xs font-medium text-foreground cursor-pointer min-h-7'
                          : 'inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-muted-foreground hover:text-foreground cursor-pointer min-h-7'
                      }
                    >
                      <IconLayoutGrid className="size-3.5" aria-hidden="true" />
                      <span>Cards</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewMode('table')}
                      aria-pressed={viewMode === 'table'}
                      aria-label="Table view"
                      className={
                        viewMode === 'table'
                          ? 'inline-flex items-center gap-1 rounded bg-surface px-2 py-1 text-xs font-medium text-foreground cursor-pointer min-h-7'
                          : 'inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-muted-foreground hover:text-foreground cursor-pointer min-h-7'
                      }
                    >
                      <IconList className="size-3.5" aria-hidden="true" />
                      <span>Table</span>
                    </button>
                  </div>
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
                    onClick={() => openSettingsTab('embeddings')}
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
                      ? 'Sync the Project Gutenberg catalog in Settings to browse public-domain books.'
                      : activeCatalogue === 'personal'
                        ? 'Add a local folder in Settings to index your PDF, EPUB, Markdown, and TXT files.'
                        : 'Try adjusting your query or adding more catalogues in Settings.'}
                  </p>
                  <Button size="sm" onClick={() => setSection('settings')}>
                    Open Settings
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
                  {viewMode === 'table' ? (
                    <div className={unifiedLoading ? 'opacity-65 transition-opacity' : ''}>
                      <LibraryItemTable
                        items={unifiedResults.items}
                        matchedPassages={unifiedResults.matchedPassages}
                        onOpen={(selected) =>
                          void handleOpenLibraryItem(
                            selected,
                            1,
                            debouncedUnifiedQuery.trim() || undefined,
                          )
                        }
                        onInspectPassage={(selected, passage) => {
                          if (selected.catalogueId === 'arxiv' && selected.metadata?.paper) {
                            handleInspectPassage(selected.metadata.paper as ArxivPaper, passage);
                          } else {
                            void handleOpenLibraryItem(
                              selected,
                              passage.pageNum,
                              debouncedUnifiedQuery.trim() || passage.matchedTerms.join(' '),
                            );
                          }
                        }}
                        onFindSimilar={handleFindSimilarItem}
                        onSelectTag={(tag) => {
                          setUnifiedFacet(tag);
                          setUnifiedPage(1);
                        }}
                      />
                    </div>
                  ) : (
                    <div className={unifiedLoading ? 'opacity-65 grid gap-4 @3xl:grid-cols-2' : 'grid gap-4 @3xl:grid-cols-2'}>
                      {unifiedResults.items.map((item) => (
                        <LibraryItemCard
                          key={item.canonicalId}
                          item={item}
                          passages={unifiedResults.matchedPassages?.[item.canonicalId]}
                          onOpen={(selected) =>
                            void handleOpenLibraryItem(
                              selected,
                              1,
                              debouncedUnifiedQuery.trim() || undefined,
                            )
                          }
                          onInspectPassage={(selected, passage) => {
                            if (selected.catalogueId === 'arxiv' && selected.metadata?.paper) {
                              handleInspectPassage(selected.metadata.paper as ArxivPaper, passage);
                            } else {
                              void handleOpenLibraryItem(
                                selected,
                                passage.pageNum,
                                debouncedUnifiedQuery.trim() || passage.matchedTerms.join(' '),
                              );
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
                  )}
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
          <SettingsPanel
            catalogues={catalogues}
            selectedPapers={selectedQueue}
            activeTab={settingsTab}
            onTabChange={(next) => {
              setSettingsTab(next);
              setHelpTopic(next);
            }}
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
            onArxivSettingsChanged={handleArxivSettingsChanged}
            onRebuildIndex={() => void handleRebuildIndex()}
            onOpenHelp={handleOpenHelp}
            onNotify={announce}
          />
        )}
            </div>
          </main>
        </div>

        {/* Panel 3: Toggleable Right Context, Search & Help Panel */}
        <ContextPanel
          open={contextOpen}
          activeTab={contextTab}
          onTabChange={setContextTab}
          helpTopic={helpTopic}
          onHelpTopicChange={setHelpTopic}
          contextItem={contextItem}
          catalogues={catalogues}
          selectedQueue={selectedQueue}
          width={contextWidth}
          onWidthChange={setContextWidth}
          onClearContext={() => setContextItem(null)}
          onClose={() => setContextOpen(false)}
          onOpenPaper={(paper, pageNum, highlightQuery) => {
            setContextItem({ kind: 'paper', paper });
            setActiveLibraryItem(null);
            setDialogLayout('split');
            setDialogInitialPage(pageNum);
            setDialogInitialVersion(undefined);
            setDialogHighlightQuery(highlightQuery);
            setActivePaper(paper);
          }}
          onOpenLibraryItem={(item, pageNum, highlightQuery) =>
            void handleOpenLibraryItem(item, pageNum, highlightQuery)
          }
          onFindSimilar={(catalogueId, itemId, title) =>
            setSimilarSource({ catalogueId, itemId, title })
          }
          onOpenSettingsTab={openSettingsTab}
          onNotify={announce}
        />
      </div>

      {/* Slim live status bar only when background indexing is active */}
      {status?.mode === 'indexing' && (
        <footer className="lip-statusbar shrink-0" aria-label="Indexing status">
          <span className="sb-status">INDEXING {status.progressPercent}%</span>
          <span className="sb-center truncate">
            Indexing {status.filePath} ({status.indexedCount.toLocaleString('en-US')} records)
          </span>
        </footer>
      )}

      <ToastStack toasts={toasts} onDismiss={dismissToast} />

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        commands={paletteCommands}
        onOpenLibraryItem={(item, pageNum, highlightQuery) =>
          void handleOpenLibraryItem(item, pageNum, highlightQuery)
        }
        onOpenPassage={(passage, q) => void handleInspectContextPassage(passage, q)}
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
