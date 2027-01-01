import { useEffect, useMemo, useRef, useState } from 'react';
import {
  IconAlertTriangle,
  IconArrowLeft,
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
  IconCopy,
  IconDownload,
  IconExternalLink,
  IconFileText,
  IconFileTypePdf,
  IconLayoutColumns,
  IconRefresh,
  IconSparkles,
  IconX,
} from '@tabler/icons-react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type {
  DocumentMarkdownResponse,
  LibraryItem,
} from '../../server/types.ts';
import { encodeArxivIdForPath } from '@/lib/arxiv';
import { downloadLibraryItem, fetchItemContent } from '@/lib/api';
import { MarkdownView } from '@/components/MarkdownView';
import { ReaderShell, type ReaderVariant } from '@/components/ReaderShell';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface DocumentReaderDialogProps {
  item: LibraryItem | null;
  initialSection?: number;
  highlightQuery?: string;
  onClose: () => void;
  onNotify: (message: string) => void;
  onDownloaded?: (item: LibraryItem) => void;
  onFindSimilar?: (item: LibraryItem) => void;
  variant?: ReaderVariant;
}

type PersonalPdfView = 'pdf' | 'markdown' | 'side-by-side';

export function DocumentReaderDialog({
  item,
  initialSection = 1,
  highlightQuery,
  onClose,
  onNotify,
  onDownloaded,
  onFindSimilar,
  variant = 'dialog',
}: DocumentReaderDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const closeReader = () => {
    if (variant === 'inline') {
      onClose();
    } else {
      dialogRef.current?.close();
    }
  };
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [doc, setDoc] = useState<DocumentMarkdownResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [downloadingFormat, setDownloadingFormat] = useState<'epub' | 'txt' | null>(null);
  const [downloadedState, setDownloadedState] = useState(false);
  const [activeVersion, setActiveVersion] = useState<string | undefined>(undefined);
  const [sectionNum, setSectionNum] = useState(initialSection);
  const [scope, setScope] = useState<'section' | 'all'>('section');
  const [pdfView, setPdfView] = useState<PersonalPdfView>('markdown');
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const isPersonalPdf = Boolean(
    item && item.catalogueId === 'personal' && item.format === 'pdf',
  );
  const isAvailable = Boolean(item?.downloaded || downloadedState);

  const highlightTerms = useMemo(() => {
    if (!highlightQuery?.trim()) return [];
    return highlightQuery
      .split(/\s+/)
      .map((s) => s.replace(/^["'()]+|["'(),.;:!?]+$/g, '').trim())
      .filter((s) => s.length >= 2);
  }, [highlightQuery]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (item && !dialog.open) {
      dialog.showModal();
    } else if (!item && dialog.open) {
      dialog.close();
    }
  }, [item]);

  const canonicalId = item?.canonicalId ?? null;
  useEffect(() => {
    if (!item) return;
    setDownloadedState(item.downloaded);
    setActiveVersion(item.downloaded ? item.version : undefined);
    setSectionNum(initialSection && initialSection >= 1 ? initialSection : 1);
    setScope('section');
    setError(null);
    setDoc(null);
    setPdfDoc(null);
    setPdfError(null);
    setPdfView(
      item.catalogueId === 'personal' && item.format === 'pdf'
        ? 'side-by-side'
        : 'markdown',
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canonicalId, initialSection]);

  useEffect(() => {
    if (!item || !isAvailable) {
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setError(null);

    fetchItemContent(item.catalogueId, item.id, activeVersion, controller.signal)
      .then((res) => {
        setDoc(res);
        setSectionNum((prev) =>
          Math.min(Math.max(1, prev), Math.max(1, res.pageCount)),
        );
        setLoading(false);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Failed to load content.');
        setLoading(false);
      });

    return () => controller.abort();
  }, [item?.catalogueId, item?.id, activeVersion, isAvailable]);

  const needsPersonalPdf = Boolean(item && isPersonalPdf && pdfView !== 'markdown');

  useEffect(() => {
    if (!item || !needsPersonalPdf) {
      setPdfDoc(null);
      return;
    }
    let cancelled = false;
    let loaded: pdfjsLib.PDFDocumentProxy | null = null;
    setPdfError(null);
    const rawUrl = `/api/items/personal/${encodeArxivIdForPath(item.id)}/raw`;
    const task = pdfjsLib.getDocument({ url: rawUrl, withCredentials: false });
    task.promise
      .then((proxy) => {
        if (cancelled) {
          void proxy.destroy();
          return;
        }
        loaded = proxy;
        setPdfDoc(proxy);
      })
      .catch((err) => {
        if (!cancelled) {
          setPdfError(
            err instanceof Error ? err.message : 'Failed to render PDF preview.',
          );
        }
      });

    return () => {
      cancelled = true;
      void task.destroy();
      if (loaded) void loaded.destroy();
    };
  }, [item, needsPersonalPdf]);

  useEffect(() => {
    if (!pdfDoc || !canvasRef.current || pdfView === 'markdown') return;
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;
    pdfDoc
      .getPage(Math.min(Math.max(1, sectionNum), pdfDoc.numPages))
      .then((page) => {
        if (cancelled || !canvasRef.current) return;
        const canvas = canvasRef.current;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const viewport = page.getViewport({ scale: 1.1 });
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        renderTask = page.render({ canvas, canvasContext: ctx, viewport });
        return renderTask.promise;
      })
      .catch(() => {
        // ignore cancelled render
      });
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [pdfDoc, sectionNum, pdfView]);

  const handleDownload = async (format: 'epub' | 'txt') => {
    if (!item) return;
    setDownloadingFormat(format);
    setError(null);
    try {
      await downloadLibraryItem(item.catalogueId, item.id, { format });
      setActiveVersion(format);
      setDownloadedState(true);
      onDownloaded?.({ ...item, downloaded: true, format, version: format });
      onNotify(`Downloaded "${item.title}" (${format.toUpperCase()}) locally.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed.');
    } finally {
      setDownloadingFormat(null);
    }
  };

  const totalSections = doc?.pageCount ?? pdfDoc?.numPages ?? 0;

  const currentPage = useMemo(() => {
    if (!doc || !Array.isArray(doc.pages)) return null;
    return doc.pages.find((p) => p.pageNum === sectionNum) ?? doc.pages[0] ?? null;
  }, [doc, sectionNum]);

  const handleCopy = async () => {
    if (!doc) return;
    const text =
      scope === 'all' ? doc.fullMarkdown : currentPage?.markdown ?? '';
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      onNotify(`Copied Markdown for "${item?.title ?? ''}".`);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      onNotify('Could not copy Markdown.');
    }
  };

  return (
    <ReaderShell
      variant={variant}
      open={Boolean(item)}
      dialogRef={dialogRef}
      labelledBy="document-reader-title"
      onDialogClose={onClose}
      dialogClassName="w-[96vw] max-w-[1400px] h-[90vh] max-h-[90vh] overflow-hidden"
    >
      {item && (
        <div className="@container flex h-full flex-col bg-surface text-foreground">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-background-subtle px-4 py-3 sm:px-5">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <Badge variant={item.catalogueId === 'gutenberg' ? 'info' : 'success'}>
                  {item.catalogueId === 'gutenberg' ? 'Project Gutenberg' : 'Personal Library'}
                </Badge>
                <Badge variant="outline" className="font-mono text-[10px] uppercase">
                  {item.format}
                </Badge>
                <span className="font-mono">{item.id}</span>
              </div>
              <h1
                id="document-reader-title"
                className="mt-1 font-serif text-base sm:text-lg font-semibold leading-snug text-foreground line-clamp-1"
              >
                {item.title}
              </h1>
              <p className="text-xs text-muted-foreground line-clamp-1">
                {item.authors}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {isPersonalPdf && isAvailable && (
                <div
                  role="group"
                  aria-label="Document view mode"
                  className="inline-flex rounded-md border border-border bg-surface p-0.5"
                >
                  <button
                    type="button"
                    onClick={() => setPdfView('pdf')}
                    aria-pressed={pdfView === 'pdf'}
                    className={cn(
                      'inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium cursor-pointer',
                      pdfView === 'pdf'
                        ? 'bg-primary-soft text-primary'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <IconFileTypePdf className="size-3.5" aria-hidden="true" />
                    <span>PDF</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPdfView('markdown')}
                    aria-pressed={pdfView === 'markdown'}
                    className={cn(
                      'inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium cursor-pointer',
                      pdfView === 'markdown'
                        ? 'bg-primary-soft text-primary'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <IconFileText className="size-3.5" aria-hidden="true" />
                    <span>Markdown</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPdfView('side-by-side')}
                    aria-pressed={pdfView === 'side-by-side'}
                    className={cn(
                      'inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium cursor-pointer',
                      pdfView === 'side-by-side'
                        ? 'bg-primary-soft text-primary'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <IconLayoutColumns className="size-3.5" aria-hidden="true" />
                    <span>Side-by-Side</span>
                  </button>
                </div>
              )}

              {onFindSimilar && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => onFindSimilar(item)}
                >
                  <IconSparkles className="size-3.5" aria-hidden="true" />
                  <span>Find Similar</span>
                </Button>
              )}

              {item.externalUrl && (
                <Button asChild size="sm" variant="outline">
                  <a href={item.externalUrl} target="_blank" rel="noopener noreferrer">
                    <span>Source</span>
                    <IconExternalLink className="size-3.5" aria-hidden="true" />
                  </a>
                </Button>
              )}

              <Button
                variant="outline"
                size="icon"
                autoFocus
                onClick={closeReader}
                aria-label={variant === 'inline' ? 'Back to results' : 'Close document reader'}
              >
                {variant === 'inline' ? (
                  <IconArrowLeft className="size-4" aria-hidden="true" />
                ) : (
                  <IconX className="size-4" aria-hidden="true" />
                )}
              </Button>
            </div>
          </div>

          {!isAvailable ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <div className="max-w-md rounded-xl border border-border bg-background-subtle p-6 text-center space-y-4">
                <h2 className="text-base font-semibold text-foreground">
                  Download to read offline
                </h2>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  Choose a format to download <strong>{item.title}</strong> to local
                  storage. Its chapters will be indexed automatically for passage search.
                </p>
                {error && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning-soft p-2.5 text-left text-xs text-warning"
                  >
                    <IconAlertTriangle className="size-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{error}</span>
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button
                    disabled={downloadingFormat !== null}
                    onClick={() => void handleDownload('epub')}
                  >
                    {downloadingFormat === 'epub' ? (
                      <IconRefresh className="size-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <IconDownload className="size-4" aria-hidden="true" />
                    )}
                    <span>Download EPUB</span>
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={downloadingFormat !== null}
                    onClick={() => void handleDownload('txt')}
                  >
                    {downloadingFormat === 'txt' ? (
                      <IconRefresh className="size-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <IconDownload className="size-4" aria-hidden="true" />
                    )}
                    <span>Download Plain Text</span>
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex flex-1 flex-col min-h-0">
              {totalSections > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-4 py-2 text-xs">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      size="icon"
                      variant="outline"
                      disabled={sectionNum <= 1}
                      onClick={() => setSectionNum((s) => Math.max(1, s - 1))}
                      aria-label="Previous section"
                    >
                      <IconChevronLeft className="size-4" aria-hidden="true" />
                    </Button>
                    <span className="font-mono text-muted-foreground px-1">
                      {isPersonalPdf ? 'Page' : 'Section'} {sectionNum} / {totalSections}
                    </span>
                    <Button
                      size="icon"
                      variant="outline"
                      disabled={sectionNum >= totalSections}
                      onClick={() => setSectionNum((s) => Math.min(totalSections, s + 1))}
                      aria-label="Next section"
                    >
                      <IconChevronRight className="size-4" aria-hidden="true" />
                    </Button>
                    {totalSections > 1 && (
                      <select
                        aria-label={`Jump to ${isPersonalPdf ? 'page' : 'section'}`}
                        value={sectionNum}
                        onChange={(e) => setSectionNum(Number(e.target.value))}
                        className="h-7 rounded border border-border-strong bg-surface px-1.5 font-mono text-[11px] text-foreground cursor-pointer"
                      >
                        {Array.from({ length: totalSections }, (_, idx) => idx + 1).map((n) => (
                          <option key={n} value={n}>
                            {isPersonalPdf ? `Page ${n}` : `Section ${n}`}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    {(!isPersonalPdf || pdfView === 'markdown') && (
                      <div className="inline-flex rounded border border-border bg-background-subtle p-0.5">
                        <button
                          type="button"
                          onClick={() => setScope('section')}
                          aria-pressed={scope === 'section'}
                          className={cn(
                            'rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer',
                            scope === 'section'
                              ? 'bg-surface text-foreground shadow-xs'
                              : 'text-muted-foreground hover:text-foreground',
                          )}
                        >
                          This {isPersonalPdf ? 'page' : 'section'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setScope('all')}
                          aria-pressed={scope === 'all'}
                          className={cn(
                            'rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer',
                            scope === 'all'
                              ? 'bg-surface text-foreground shadow-xs'
                              : 'text-muted-foreground hover:text-foreground',
                          )}
                        >
                          All
                        </button>
                      </div>
                    )}
                    <Button size="sm" variant="ghost" onClick={() => void handleCopy()}>
                      {copied ? (
                        <IconCheck className="size-3.5 text-success" aria-hidden="true" />
                      ) : (
                        <IconCopy className="size-3.5" aria-hidden="true" />
                      )}
                      <span>{copied ? 'Copied' : 'Copy Markdown'}</span>
                    </Button>
                  </div>
                </div>
              )}

              <div
                className={cn(
                  'flex-1 overflow-auto p-4 min-h-0',
                  isPersonalPdf && pdfView === 'side-by-side'
                    ? 'grid grid-cols-1 @4xl:grid-cols-2 gap-4'
                    : '',
                )}
              >
                {isPersonalPdf && pdfView !== 'markdown' && (
                  <div className="flex flex-col items-center gap-2 overflow-auto">
                    {pdfError && (
                      <div role="alert" className="w-full rounded-lg border border-warning/30 bg-warning-soft p-2.5 text-xs text-warning">
                        {pdfError}
                      </div>
                    )}
                    <canvas
                      ref={canvasRef}
                      aria-label={`PDF page ${sectionNum} of ${item.title}`}
                      className="max-w-full rounded bg-white shadow-md"
                    />
                  </div>
                )}

                {(!isPersonalPdf || pdfView !== 'pdf') && (
                  <div className="mx-auto max-w-3xl space-y-6">
                    {loading && (
                      <div role="status" className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
                        <IconRefresh className="size-4 animate-spin text-primary" aria-hidden="true" />
                        <span>Loading content…</span>
                      </div>
                    )}
                    {error && (
                      <div role="alert" className="rounded-lg border border-warning/30 bg-warning-soft p-3 text-xs text-warning">
                        {error}
                      </div>
                    )}
                    {!loading && doc && (
                      (scope === 'all' && !(isPersonalPdf && pdfView === 'side-by-side')
                        ? doc.pages
                        : currentPage
                          ? [currentPage]
                          : []
                      ).map((pageEntry) => (
                        <article key={pageEntry.pageNum} className="space-y-2">
                          {scope === 'all' && (
                            <h2 className="font-mono text-xs font-semibold text-primary border-b border-border pb-1">
                              {isPersonalPdf ? `Page ${pageEntry.pageNum}` : `Section ${pageEntry.pageNum}`}
                            </h2>
                          )}
                          <MarkdownView
                            markdown={pageEntry.markdown ?? ''}
                            highlightTerms={highlightTerms}
                          />
                        </article>
                      ))
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </ReaderShell>
  );
}
