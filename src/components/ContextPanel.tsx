import { useEffect, useRef, useState } from 'react';
import {
  IconBook2,
  IconCheck,
  IconCopy,
  IconExternalLink,
  IconHelpCircle,
  IconSparkles,
  IconX,
} from '@tabler/icons-react';
import {
  ARXIV_KAGGLE_DATASET_URL,
  type ArxivPaper,
  type CatalogueSummary,
  type LibraryItem,
  type SimilarItemsResponse,
} from '../../server/types.ts';
import { fetchSimilarItems } from '@/lib/api';
import {
  CONTEXT_WIDTH_MAX,
  CONTEXT_WIDTH_MIN,
  clampContextWidth,
} from '@/lib/ui-state';
import type { SettingsTab } from '@/components/SourcesPanel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export type ContextPanelTab = 'context' | 'help';

export type ContextFocusItem =
  | { kind: 'paper'; paper: ArxivPaper }
  | { kind: 'library'; item: LibraryItem };

export interface ContextPanelProps {
  open: boolean;
  activeTab: ContextPanelTab;
  onTabChange: (tab: ContextPanelTab) => void;
  helpTopic: SettingsTab;
  onHelpTopicChange: (topic: SettingsTab) => void;
  contextItem: ContextFocusItem | null;
  catalogues: CatalogueSummary[];
  selectedQueue: ArxivPaper[];
  width?: number;
  onWidthChange?: (width: number) => void;
  onClearContext?: () => void;
  onClose: () => void;
  onOpenPaper: (paper: ArxivPaper, pageNum?: number, highlightQuery?: string) => void;
  onOpenLibraryItem: (item: LibraryItem, pageNum?: number, highlightQuery?: string) => void;
  onFindSimilar: (catalogueId: string, itemId: string, title?: string) => void;
  onOpenSettingsTab: (tab: SettingsTab) => void;
  onNotify: (message: string) => void;
}

const HELP_TOPICS: Array<{
  id: SettingsTab;
  label: string;
  summary: string;
  steps: string[];
  link?: { label: string; href: string };
  codeHint?: string;
}> = [
  {
    id: 'arxiv',
    label: 'arXiv',
    summary:
      'Configure where the local arXiv OAI JSON metadata snapshot (arxiv-metadata-oai-snapshot.json) is stored, trigger SQLite FTS5 indexing, and generate gsutil bulk-download commands for GCS.',
    link: {
      label: 'Kaggle: Cornell-University/arxiv',
      href: ARXIV_KAGGLE_DATASET_URL,
    },
    steps: [
      'Download the dataset archive from Kaggle (Cornell-University/arxiv) and extract arxiv-metadata-oai-snapshot.json.',
      'Paste the full path into Settings → arXiv and click Save & Index (saved in <cacheDir>/arxiv-settings.json).',
      'Check papers in the Library to queue them and copy ready-to-run gsutil commands in Settings → arXiv.',
      'Point ARXIV_PDF_DIR or --pdf-dir at your mirrored directory for offline PDF reading.',
    ],
    codeHint: '--metadata /path/to/arxiv-metadata-oai-snapshot.json  |  gsutil cp gs://arxiv-dataset/arxiv/arxiv/pdf/2003/ ./pdfs/',
  },
  {
    id: 'gutenberg',
    label: 'Project Gutenberg',
    summary:
      'Import the Project Gutenberg book metadata catalog so you can search public-domain books alongside arXiv and personal files.',
    steps: [
      'Click Sync Official Catalog CSV to fetch metadata on demand.',
      'Or import a pre-downloaded pg_catalog.csv / .csv.gz file from disk.',
      'Individual EPUB/TXT books are only downloaded when you click Download.',
    ],
    codeHint: 'rsync -av --del aleph.gutenberg.org::gutenberg-epub ./gutenberg-epub/',
  },
  {
    id: 'personal',
    label: 'Personal Folders',
    summary:
      'Add local directories containing PDF, EPUB, Markdown, TXT, or HTML documents. Indexing runs privately on your device with zero uploads.',
    steps: [
      'Enter an absolute folder path and optional display label.',
      'Click Add & Scan to index supported documents into the Personal Library catalogue.',
      'Use Rescan All after adding, editing, or deleting files in your folders.',
    ],
  },
  {
    id: 'embeddings',
    label: 'Embeddings',
    summary:
      'Download open-weight embedding models (Qwen3, Nomic, Jina) to enable Semantic Search, Hybrid Search, Find Similar, Semantic Map, and Compare.',
    steps: [
      'Choose ONNX (cross-platform CPU / CUDA / CoreML) or GGUF (llama-server).',
      'Acknowledge non-commercial license prompts if required by a specific model.',
      'Start an indexing tier (Downloaded files, Slice, or Full Archive).',
      'Select your preferred Matryoshka dimension size if supported by the model.',
    ],
  },
];

export function ContextPanel({
  open,
  activeTab,
  onTabChange,
  helpTopic,
  onHelpTopicChange,
  contextItem,
  catalogues,
  selectedQueue,
  width,
  onWidthChange,
  onClearContext,
  onClose,
  onOpenPaper,
  onOpenLibraryItem,
  onFindSimilar,
  onOpenSettingsTab,
  onNotify,
}: ContextPanelProps) {
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const [similarData, setSimilarData] = useState<SimilarItemsResponse | null>(null);
  const [similarBusy, setSimilarBusy] = useState(false);
  const [copiedId, setCopiedId] = useState(false);

  // On mobile viewports (< 1024px), move focus into the overlay when opened (U19)
  useEffect(() => {
    if (!open) return;
    const isNarrow =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(max-width: 1023px)').matches;
    if (isNarrow) {
      closeBtnRef.current?.focus();
    }
  }, [open]);

  const activeCatalogueId =
    contextItem?.kind === 'paper'
      ? 'arxiv'
      : (contextItem?.item.catalogueId ?? null);
  const activeItemId =
    contextItem?.kind === 'paper'
      ? contextItem.paper.id
      : (contextItem?.item.id ?? null);

  // Inline related-items preview for the focused item
  useEffect(() => {
    if (!open || activeTab !== 'context' || !activeCatalogueId || !activeItemId) {
      setSimilarData(null);
      return;
    }
    const controller = new AbortController();
    setSimilarBusy(true);
    fetchSimilarItems(activeCatalogueId, activeItemId, { limit: 5 }, controller.signal)
      .then((res) => {
        setSimilarData(res);
        setSimilarBusy(false);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setSimilarData(null);
        setSimilarBusy(false);
      });
    return () => controller.abort();
  }, [open, activeTab, activeCatalogueId, activeItemId]);

  if (!open) return null;

  const focusedTitle =
    contextItem?.kind === 'paper'
      ? contextItem.paper.title.replace(/\s+/g, ' ').trim()
      : contextItem?.item.title ?? '';
  const focusedAuthors =
    contextItem?.kind === 'paper'
      ? contextItem.paper.authors
      : contextItem?.item.authors ?? '';
  const focusedSummary =
    contextItem?.kind === 'paper'
      ? contextItem.paper.abstract
      : contextItem?.item.summary ?? '';
  const focusedTags =
    contextItem?.kind === 'paper'
      ? contextItem.paper.categories.split(/\s+/).filter(Boolean)
      : contextItem?.item.tags ?? [];

  const handleCopyId = async () => {
    if (!activeItemId) return;
    try {
      await navigator.clipboard.writeText(activeItemId);
      setCopiedId(true);
      onNotify(`Copied ${activeItemId} to clipboard.`);
      window.setTimeout(() => setCopiedId(false), 1600);
    } catch {
      onNotify('Could not copy identifier.');
    }
  };

  const currentWidth = clampContextWidth(width ?? 360);

  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!onWidthChange) return;
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const onMove = (e: PointerEvent) => {
      onWidthChange(clampContextWidth(window.innerWidth - e.clientX));
    };
    const onUp = (e: PointerEvent) => {
      target.releasePointerCapture(e.pointerId);
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
  };

  const onResizeKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!onWidthChange) return;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onWidthChange(clampContextWidth(currentWidth + 24));
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      onWidthChange(clampContextWidth(currentWidth - 24));
    } else if (event.key === 'Home') {
      event.preventDefault();
      onWidthChange(CONTEXT_WIDTH_MIN);
    } else if (event.key === 'End') {
      event.preventDefault();
      onWidthChange(CONTEXT_WIDTH_MAX);
    }
  };

  return (
    <>
      {/* Mobile backdrop for overlay dismissal (U19) */}
      <div
        className="fixed inset-0 z-30 bg-black/60 backdrop-blur-[2px] lg:hidden"
        aria-hidden="true"
        onClick={onClose}
      />
      <aside
        id="context-panel"
        aria-label="Context and help"
        className="fixed inset-y-0 right-0 z-40 flex w-[min(25rem,92dvw)] flex-col border-l border-border-strong bg-background-subtle shadow-2xl lg:relative lg:z-auto lg:w-auto lg:border-border lg:shadow-none lg:min-h-0"
      >
      {onWidthChange && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize context panel"
          aria-valuemin={CONTEXT_WIDTH_MIN}
          aria-valuemax={CONTEXT_WIDTH_MAX}
          aria-valuenow={currentWidth}
          tabIndex={0}
          onPointerDown={startResize}
          onKeyDown={onResizeKey}
          className="absolute inset-y-0 -left-1 z-10 hidden w-2 cursor-col-resize touch-none hover:bg-primary/40 focus-visible:bg-primary/60 lg:block"
        />
      )}

      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2.5">
        <span className="text-xs font-semibold text-foreground truncate">
          Context
        </span>
        <button
          ref={closeBtnRef}
          type="button"
          onClick={onClose}
          aria-label="Close context panel"
          className="inline-flex size-7 items-center justify-center rounded-md border border-border bg-surface text-muted-foreground hover:border-primary hover:text-foreground cursor-pointer"
        >
          <IconX className="size-4" aria-hidden="true" />
        </button>
      </div>

      {/* Folder-style tabs */}
      <div
        role="tablist"
        aria-label="Context panel views"
        className="flex items-end gap-1 border-b border-primary bg-background-subtle px-2.5 pt-2"
      >
        {(
          [
            { id: 'context', label: 'Context', icon: IconBook2 },
            { id: 'help', label: 'Help', icon: IconHelpCircle },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => onTabChange(tab.id)}
              className={cn(
                'relative inline-flex items-center gap-1.5 rounded-t-md border border-b-0 px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer min-h-8',
                selected
                  ? 'border-primary bg-surface text-foreground after:absolute after:inset-x-0 after:bottom-0 after:border-b-[3px] after:border-pink-bright'
                  : 'border-primary/50 bg-background-subtle text-muted-foreground hover:bg-surface-hover hover:text-foreground',
              )}
            >
              <Icon className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      <div className="panel-scroll flex-1 p-3 space-y-3 bg-surface">
        {activeTab === 'context' && (
          <div role="tabpanel" aria-label="Added context" className="space-y-3">
            {contextItem && activeCatalogueId && activeItemId ? (
              <>
                <div className="rounded-md border border-primary/50 bg-background-subtle p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5">
                      <Badge variant="default">{activeCatalogueId}</Badge>
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {activeItemId}
                      </span>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void handleCopyId()}
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-surface-hover hover:text-foreground cursor-pointer"
                      >
                        {copiedId ? (
                          <IconCheck className="size-3 text-success" aria-hidden="true" />
                        ) : (
                          <IconCopy className="size-3" aria-hidden="true" />
                        )}
                        <span>{copiedId ? 'Copied' : 'Copy ID'}</span>
                      </button>
                      {onClearContext && (
                        <button
                          type="button"
                          onClick={onClearContext}
                          aria-label="Clear focused item"
                          className="rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-surface-hover hover:text-foreground cursor-pointer"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>

                  <h2 className="font-serif text-sm font-semibold leading-snug text-foreground">
                    {focusedTitle}
                  </h2>
                  {focusedAuthors && (
                    <p className="text-xs text-muted-foreground">{focusedAuthors}</p>
                  )}

                  {focusedTags.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {focusedTags.slice(0, 6).map((tag) => (
                        <Badge key={tag} variant="outline" className="py-0 text-[10px]">
                          {tag}
                        </Badge>
                      ))}
                    </div>
                  )}

                  {focusedSummary && (
                    <p className="text-xs leading-relaxed text-muted-foreground line-clamp-6">
                      {focusedSummary}
                    </p>
                  )}

                  <div className="flex flex-wrap gap-1.5 pt-1">
                    <Button
                      size="sm"
                      onClick={() => {
                        if (contextItem.kind === 'paper') {
                          onOpenPaper(contextItem.paper);
                        } else {
                          onOpenLibraryItem(contextItem.item);
                        }
                      }}
                    >
                      <IconBook2 className="size-3.5" aria-hidden="true" />
                      <span>Open Reader</span>
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        onFindSimilar(activeCatalogueId, activeItemId, focusedTitle)
                      }
                    >
                      <IconSparkles className="size-3.5" aria-hidden="true" />
                      <span>Find Similar</span>
                    </Button>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="font-mono text-xs font-bold text-foreground">
                      Related Items
                    </h3>
                    {similarData?.modelSlug && (
                      <span className="font-mono text-[10px] text-muted-foreground">
                        {similarData.modelSlug}
                      </span>
                    )}
                  </div>

                  {similarBusy && (
                    <p className="font-mono text-xs text-muted-foreground">
                      Finding related items…
                    </p>
                  )}

                  {!similarBusy && (!similarData || similarData.items.length === 0) && (
                    <div className="rounded-md border border-dashed border-border p-3 text-xs text-muted-foreground space-y-2">
                      <p>
                        {similarData?.error
                          ? similarData.error
                          : 'No semantic neighbors available yet for this item.'}
                      </p>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => onOpenSettingsTab('embeddings')}
                      >
                        Configure Embeddings
                      </Button>
                    </div>
                  )}

                  {!similarBusy && similarData && similarData.items.length > 0 && (
                    <ul className="space-y-1.5">
                      {similarData.items.map((hit) => (
                        <li key={hit.item.canonicalId}>
                          <button
                            type="button"
                            onClick={() => onOpenLibraryItem(hit.item, hit.bestPageNum)}
                            className="w-full rounded-md border border-border bg-background-subtle p-2 text-left hover:border-primary hover:bg-surface-hover transition-colors cursor-pointer space-y-0.5"
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="font-mono text-[10px] text-primary">
                                {hit.item.catalogueId}:{hit.item.id}
                              </span>
                              <span className="font-mono text-[10px] text-muted-foreground">
                                {Math.round(hit.score * 100)}%
                              </span>
                            </div>
                            <p className="text-xs font-medium text-foreground line-clamp-2">
                              {hit.item.title}
                            </p>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </>
            ) : (
              <div className="space-y-3">
                <div className="lip-pattern-band p-3.5 space-y-1.5 text-xs">
                  <p className="font-mono font-bold text-foreground">
                    Workspace Context
                  </p>
                  <p className="text-muted-foreground">
                    Open any paper, book, or note to pin its metadata and related semantic neighbors here. Press <kbd className="rounded border border-border px-1 font-mono">Ctrl/⌘ K</kbd> to search across everything.
                  </p>
                </div>

                {catalogues.length > 0 && (
                  <div className="space-y-1.5">
                    <h3 className="font-mono text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                      Catalogues
                    </h3>
                    <ul className="space-y-1">
                      {catalogues.map((cat) => (
                        <li
                          key={cat.id}
                          className="flex items-center justify-between rounded-md border border-border bg-background-subtle px-2.5 py-1.5 text-xs"
                        >
                          <span className="font-medium text-foreground">{cat.name}</span>
                          <span className="font-mono text-[11px] text-muted-foreground">
                            {cat.itemCount !== null
                              ? cat.itemCount.toLocaleString('en-US')
                              : '—'}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <h3 className="font-mono text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                      Bulk Queue ({selectedQueue.length})
                    </h3>
                    <button
                      type="button"
                      onClick={() => onOpenSettingsTab('arxiv')}
                      className="font-mono text-[10px] font-semibold text-primary hover:underline cursor-pointer"
                    >
                      Manage
                    </button>
                  </div>
                  {selectedQueue.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      No arXiv papers queued for bulk GCS download.
                    </p>
                  ) : (
                    <ul className="space-y-1 max-h-48 overflow-y-auto">
                      {selectedQueue.slice(0, 10).map((paper) => (
                        <li key={paper.id}>
                          <button
                            type="button"
                            onClick={() => onOpenPaper(paper)}
                            className="w-full rounded border border-border bg-background-subtle px-2 py-1.5 text-left hover:border-primary cursor-pointer"
                          >
                            <span className="block font-mono text-[10px] text-primary">
                              {paper.id}
                            </span>
                            <span className="block text-xs text-foreground truncate">
                              {paper.title}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'help' && (
          <div role="tabpanel" aria-label="Settings Help" className="space-y-3">
            <div className="space-y-1">
              <p className="font-mono text-xs font-bold text-pink-bright">
                Settings Help
              </p>
              <p className="text-xs text-muted-foreground">
                Guidance for configuring local datasets, catalogues, bulk mirrors, and embedding models.
              </p>
            </div>

            <div className="flex flex-wrap gap-1" role="group" aria-label="Help topics">
              {HELP_TOPICS.map((topic) => (
                <button
                  key={topic.id}
                  type="button"
                  aria-pressed={helpTopic === topic.id}
                  onClick={() => onHelpTopicChange(topic.id)}
                  className={cn(
                    'rounded-sm border px-2 py-1 font-mono text-[11px] font-semibold transition-colors cursor-pointer',
                    helpTopic === topic.id
                      ? 'border-pink-bright bg-pink-soft text-pink-bright'
                      : 'border-border bg-background-subtle text-muted-foreground hover:text-foreground',
                  )}
                >
                  {topic.label}
                </button>
              ))}
            </div>

            <div className="space-y-2.5">
              {[...HELP_TOPICS]
                .sort((a, b) => (a.id === helpTopic ? -1 : b.id === helpTopic ? 1 : 0))
                .map((topic) => {
                  const isActive = topic.id === helpTopic;
                  return (
                    <section
                      key={topic.id}
                      aria-label={`${topic.label} help`}
                      className={cn(
                        'rounded-md border p-3 space-y-2 text-xs',
                        isActive
                          ? 'border-primary bg-background-subtle'
                          : 'border-border bg-surface opacity-90',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="font-mono text-xs font-bold text-foreground">
                          {topic.label}
                        </h3>
                        <button
                          type="button"
                          onClick={() => onOpenSettingsTab(topic.id)}
                          className="font-mono text-[10px] font-semibold text-primary hover:underline cursor-pointer"
                        >
                          Open tab →
                        </button>
                      </div>

                      <p className="text-muted-foreground leading-relaxed">
                        {topic.summary}
                      </p>

                      {topic.link && (
                        <a
                          href={topic.link.href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-sm border border-primary/40 bg-primary-soft px-2 py-1 font-mono text-[11px] font-semibold text-primary hover:opacity-90 break-all"
                        >
                          <IconExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
                          <span>{topic.link.label}</span>
                        </a>
                      )}

                      <ul className="space-y-1 text-foreground">
                        {topic.steps.map((step, i) => (
                          <li key={i} className="flex items-start gap-2">
                            <span className="font-mono font-bold text-success shrink-0" aria-hidden="true">
                              ✓
                            </span>
                            <span className="text-muted-foreground leading-snug">{step}</span>
                          </li>
                        ))}
                      </ul>

                      {topic.codeHint && (
                        <pre className="overflow-x-auto rounded border border-border bg-surface p-2 font-mono text-[10px] text-purple-soft">
                          {topic.codeHint}
                        </pre>
                      )}
                    </section>
                  );
                })}
            </div>

            <div className="rounded-md border border-border bg-background-subtle p-3 space-y-2 text-xs">
              <h3 className="font-mono text-xs font-bold text-foreground">
                Search Qualifiers &amp; Shortcuts
              </h3>
              <ul className="space-y-1 font-mono text-xs text-muted-foreground">
                <li><code className="text-foreground">author:smith</code> filter by author</li>
                <li><code className="text-foreground">cat:cs.LG</code> filter arXiv category</li>
                <li><code className="text-foreground">source:gutenberg</code> scope catalogue</li>
                <li><code className="text-foreground">format:epub,md</code> filter formats</li>
                <li><code className="text-foreground">downloaded:true</code> local files only</li>
                <li><code className="text-foreground">Ctrl/⌘+K</code> command palette &amp; global search</li>
                <li><code className="text-foreground">/</code> focus library search</li>
                <li><code className="text-foreground">← / →</code> resize context panel (when handle focused)</li>
                <li><code className="text-foreground">Esc</code> close context panel or dialog</li>
              </ul>
            </div>
          </div>
        )}
      </div>
      </aside>
    </>
  );
}
