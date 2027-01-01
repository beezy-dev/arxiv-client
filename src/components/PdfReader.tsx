import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  IconAlertTriangle,
  IconArrowAutofitWidth,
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
  IconScan,
  IconX,
  IconZoomIn,
  IconZoomOut,
} from '@tabler/icons-react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type {
  ArxivPaper,
  DocumentMarkdownResponse,
  LocalPdfStatus,
  PdfSource,
} from '../../server/types.ts';
import { parseSearchQuery } from '../../server/query-parser.ts';
import {
  formatBytes,
  getArxivLinks,
  getLatestVersion,
  localProxyPdfUrl,
} from '@/lib/arxiv';
import {
  downloadPaperPdf,
  fetchDocumentMarkdown,
  fetchPdfStatus,
} from '@/lib/api';
import { MarkdownView } from '@/components/MarkdownView';
import { OcrWorkspace } from '@/components/OcrWorkspace';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfReaderProps {
  paper: ArxivPaper;
  initialPage?: number;
  initialVersion?: string;
  highlightQuery?: string;
  onNotify?: (message: string) => void;
  onDownloaded?: (paper: ArxivPaper) => void;
  className?: string;
}

type ViewerEngine = 'pdfjs' | 'native';
type ReaderViewMode = 'pdf' | 'markdown' | 'side-by-side' | 'ocr';

interface HighlightBox {
  leftPct: number;
  topPct: number;
  widthPct: number;
  heightPct: number;
}

function multiplyTransform(m1: number[], m2: number[]): number[] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function extractHighlightTerms(raw?: string): string[] {
  if (!raw?.trim()) return [];
  const freeText = parseSearchQuery(raw).freeText;
  const source = freeText || raw;
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const part of source.split(/\s+/)) {
    const clean = part.replace(/^["'()]+|["'(),.;:!?]+$/g, '').trim();
    if (clean.length < 2) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      terms.push(clean);
    }
  }
  return terms;
}

export function PdfReader({
  paper,
  initialPage,
  initialVersion,
  highlightQuery,
  onNotify,
  onDownloaded,
  className,
}: PdfReaderProps) {
  const defaultVersion = useMemo(
    () => initialVersion ?? getLatestVersion(paper),
    [initialVersion, paper],
  );
  const [selectedVersion, setSelectedVersion] = useState<string>(defaultVersion);
  const [source, setSource] = useState<PdfSource>('auto');
  const [engine, setEngine] = useState<ViewerEngine>('pdfjs');
  const [viewMode, setViewMode] = useState<ReaderViewMode>('pdf');
  const [markdownScope, setMarkdownScope] = useState<'page' | 'all'>('page');
  const [activeHighlightQuery, setActiveHighlightQuery] = useState<string>(
    highlightQuery ?? '',
  );

  const [localStatus, setLocalStatus] = useState<LocalPdfStatus | null>(null);
  const [checkingLocal, setCheckingLocal] = useState<boolean>(true);
  const [downloading, setDownloading] = useState<boolean>(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState<number>(0);
  const [pageNum, setPageNum] = useState<number>(initialPage && initialPage >= 1 ? Math.floor(initialPage) : 1);
  const [pageInput, setPageInput] = useState<string>(
    String(initialPage && initialPage >= 1 ? Math.floor(initialPage) : 1),
  );
  const [scale, setScale] = useState<number>(1.2);
  const [loading, setLoading] = useState<boolean>(false);
  const [rendering, setRendering] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState<number>(0);
  const [highlightBoxes, setHighlightBoxes] = useState<HighlightBox[]>([]);

  const [markdownDoc, setMarkdownDoc] = useState<DocumentMarkdownResponse | null>(null);
  const [markdownLoading, setMarkdownLoading] = useState<boolean>(false);
  const [markdownError, setMarkdownError] = useState<string | null>(null);
  const [copiedMarkdown, setCopiedMarkdown] = useState<boolean>(false);
  const markdownCacheRef = useRef<Map<string, DocumentMarkdownResponse>>(new Map());

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);

  const highlightTerms = useMemo(
    () => extractHighlightTerms(activeHighlightQuery),
    [activeHighlightQuery],
  );

  useEffect(() => {
    const startPage = initialPage && initialPage >= 1 ? Math.floor(initialPage) : 1;
    setSelectedVersion(initialVersion ?? getLatestVersion(paper));
    setPageNum(startPage);
    setPageInput(String(startPage));
    setActiveHighlightQuery(highlightQuery ?? '');
    setHighlightBoxes([]);
    setError(null);
    setDownloadError(null);
    setPdfDoc(null);
    setNumPages(0);
    setLocalStatus(null);
    setCheckingLocal(true);
    setMarkdownDoc(null);
    setMarkdownError(null);
  }, [paper, initialPage, initialVersion, highlightQuery]);

  const links = useMemo(
    () => getArxivLinks(paper, selectedVersion),
    [paper, selectedVersion],
  );

  const localPdfUrl = useMemo(
    () => localProxyPdfUrl(paper.id, { version: selectedVersion }),
    [paper.id, selectedVersion],
  );

  const nativeIframeSrc = pageNum > 1 ? `${localPdfUrl}#page=${pageNum}` : localPdfUrl;

  // Check whether this version is already stored locally (no network download)
  useEffect(() => {
    const controller = new AbortController();
    setCheckingLocal(true);
    setDownloadError(null);
    setError(null);
    setPdfDoc(null);
    setNumPages(0);
    setLocalStatus(null);
    setMarkdownDoc(null);
    setMarkdownError(null);

    fetchPdfStatus(paper.id, selectedVersion, controller.signal)
      .then((status) => {
        setLocalStatus(status);
        setCheckingLocal(false);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setLocalStatus({
          id: paper.id,
          version: selectedVersion,
          downloaded: false,
          sizeBytes: null,
          relativePath: null,
        });
        setDownloadError(
          err instanceof Error ? err.message : 'Unable to check local PDF cache.',
        );
        setCheckingLocal(false);
      });

    return () => controller.abort();
  }, [paper.id, selectedVersion, reloadNonce]);

  const isDownloaded = Boolean(localStatus?.downloaded);

  // Fetch extracted Markdown when Markdown or Side-by-Side mode is active
  useEffect(() => {
    if (!isDownloaded || viewMode === 'pdf') {
      return;
    }
    const cacheKey = `${paper.id}::${selectedVersion}`;
    const cached = markdownCacheRef.current.get(cacheKey);
    if (cached) {
      setMarkdownDoc(cached);
      setMarkdownError(null);
      setMarkdownLoading(false);
      if (numPages === 0 && cached.pageCount > 0) {
        setNumPages(cached.pageCount);
      }
      return;
    }

    const controller = new AbortController();
    setMarkdownLoading(true);
    setMarkdownError(null);

    fetchDocumentMarkdown(
      paper.id,
      { version: selectedVersion },
      controller.signal,
    )
      .then((doc) => {
        markdownCacheRef.current.set(cacheKey, doc);
        setMarkdownDoc(doc);
        setNumPages((prev) => (prev === 0 && doc.pageCount > 0 ? doc.pageCount : prev));
        setMarkdownLoading(false);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setMarkdownError(
          err instanceof Error ? err.message : 'Failed to extract Markdown.',
        );
        setMarkdownLoading(false);
      });

    return () => controller.abort();
  }, [isDownloaded, viewMode, paper.id, selectedVersion]);

  const needsPdfJs =
    isDownloaded &&
    (viewMode === 'side-by-side' ||
      viewMode === 'ocr' ||
      (viewMode === 'pdf' && engine === 'pdfjs'));

  // Only load into PDF.js once the file is confirmed stored locally
  useEffect(() => {
    if (!needsPdfJs) {
      setPdfDoc(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    let loadedDoc: pdfjsLib.PDFDocumentProxy | null = null;

    setLoading(true);
    setError(null);
    setPdfDoc(null);
    setHighlightBoxes([]);

    loadingTask = pdfjsLib.getDocument({
      url: localPdfUrl,
      withCredentials: false,
    });

    loadingTask.promise
      .then((doc) => {
        if (cancelled) {
          void doc.destroy();
          return;
        }
        loadedDoc = doc;
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setPageNum((prev) => {
          const clamped = Math.min(Math.max(1, prev), doc.numPages);
          setPageInput(String(clamped));
          return clamped;
        });
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg || 'Failed to load local PDF document.');
        setLoading(false);
      });

    return () => {
      cancelled = true;
      if (loadingTask) {
        void loadingTask.destroy();
      }
      if (loadedDoc) {
        void loadedDoc.destroy();
      }
    };
  }, [needsPdfJs, localPdfUrl]);

  useEffect(() => {
    if (!needsPdfJs || !pdfDoc || !canvasRef.current) {
      return;
    }

    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;
    setRendering(true);
    setHighlightBoxes([]);

    pdfDoc
      .getPage(pageNum)
      .then(async (page) => {
        if (cancelled || !canvasRef.current) return;
        const canvas = canvasRef.current;
        const context = canvas.getContext('2d');
        if (!context) {
          setRendering(false);
          return;
        }
        const dpr =
          typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
        const viewport = page.getViewport({ scale });

        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        context.setTransform(dpr, 0, 0, dpr, 0, 0);
        renderTask = page.render({
          canvas,
          canvasContext: context,
          viewport,
        });
        await renderTask.promise;

        if (cancelled) return;

        if (
          highlightTerms.length > 0 &&
          typeof page.getTextContent === 'function' &&
          viewport.width > 0 &&
          viewport.height > 0
        ) {
          try {
            const textContent = await page.getTextContent();
            if (cancelled) return;
            const vpTransform = Array.isArray(viewport.transform)
              ? viewport.transform
              : [scale, 0, 0, -scale, 0, viewport.height];
            const lowerTerms = highlightTerms.map((t) => t.toLowerCase());
            const boxes: HighlightBox[] = [];

            for (const rawItem of textContent.items ?? []) {
              if (!rawItem || typeof rawItem !== 'object') continue;
              const item = rawItem as {
                str?: string;
                transform?: number[];
                width?: number;
                height?: number;
              };
              if (!item.str) continue;
              const lowerStr = item.str.toLowerCase();
              if (!lowerTerms.some((term) => lowerStr.includes(term))) {
                continue;
              }
              const itemTransform = Array.isArray(item.transform)
                ? item.transform
                : [1, 0, 0, 1, 0, 0];
              const tx = multiplyTransform(vpTransform, itemTransform);
              const fontHeight =
                Math.hypot(tx[2], tx[3]) ||
                Math.abs((item.height ?? 12) * scale) ||
                12;
              const itemWidth = Math.max(
                8,
                (item.width ?? item.str.length * 5) * scale,
              );
              const left = Math.max(0, tx[4]);
              const top = Math.max(0, tx[5] - fontHeight);
              boxes.push({
                leftPct: (left / viewport.width) * 100,
                topPct: (top / viewport.height) * 100,
                widthPct: Math.min(100, (itemWidth / viewport.width) * 100),
                heightPct: Math.min(100, (fontHeight / viewport.height) * 100),
              });
            }
            setHighlightBoxes(boxes);
          } catch {
            setHighlightBoxes([]);
          }
        }
      })
      .then(() => {
        if (!cancelled) {
          setRendering(false);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        const name = err instanceof Error ? err.name : '';
        if (name !== 'RenderingCancelledException') {
          setError(err instanceof Error ? err.message : String(err));
        }
        setRendering(false);
      });

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [needsPdfJs, pdfDoc, pageNum, scale, highlightTerms]);

  const handleDownload = useCallback(async () => {
    setDownloading(true);
    setDownloadError(null);
    setError(null);
    try {
      const saved = await downloadPaperPdf(paper.id, {
        source,
        version: selectedVersion,
      });
      markdownCacheRef.current.delete(`${paper.id}::${selectedVersion}`);
      setLocalStatus(saved);
      onDownloaded?.(paper);
      onNotify?.(`Downloaded ${paper.id} (${saved.version}) and saved locally.`);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to download PDF.';
      setDownloadError(message);
    } finally {
      setDownloading(false);
    }
  }, [paper, source, selectedVersion, onNotify, onDownloaded]);

  const goToPage = useCallback(
    (next: number) => {
      if (numPages <= 0) return;
      const clamped = Math.min(Math.max(1, Math.floor(next)), numPages);
      setPageNum(clamped);
      setPageInput(String(clamped));
    },
    [numPages],
  );

  const handleFitWidth = useCallback(async () => {
    if (!pdfDoc || !viewportRef.current) return;
    try {
      const page = await pdfDoc.getPage(pageNum);
      const baseViewport = page.getViewport({ scale: 1 });
      const available =
        viewMode === 'side-by-side' || viewMode === 'ocr'
          ? Math.floor(viewportRef.current.clientWidth / 2) - 40
          : viewportRef.current.clientWidth - 32;
      if (available > 100 && baseViewport.width > 0) {
        const nextScale = Math.min(
          3,
          Math.max(0.5, available / baseViewport.width),
        );
        setScale(Number(nextScale.toFixed(2)));
      }
    } catch {
      // ignore fit-width measurement errors
    }
  }, [pdfDoc, pageNum, viewMode]);

  const commitPageInput = () => {
    const parsed = Number(pageInput);
    if (Number.isFinite(parsed)) {
      goToPage(parsed);
    } else {
      setPageInput(String(pageNum));
    }
  };

  const currentMarkdownPage = useMemo(() => {
    if (!markdownDoc || !Array.isArray(markdownDoc.pages)) return null;
    return markdownDoc.pages.find((p) => p.pageNum === pageNum) ?? markdownDoc.pages[0] ?? null;
  }, [markdownDoc, pageNum]);

  const handleCopyMarkdown = async () => {
    if (!markdownDoc) return;
    const text =
      viewMode === 'markdown' && markdownScope === 'all'
        ? markdownDoc.fullMarkdown
        : currentMarkdownPage?.markdown ?? '';
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMarkdown(true);
      onNotify?.(`Copied extracted Markdown for ${paper.id} to clipboard.`);
      window.setTimeout(() => setCopiedMarkdown(false), 1800);
    } catch {
      onNotify?.('Could not copy Markdown.');
    }
  };

  const renderMarkdownPane = (syncedSinglePage: boolean) => {
    if (markdownLoading) {
      return (
        <div
          role="status"
          className="flex flex-col items-center justify-center gap-2 py-12 text-xs text-muted-foreground"
        >
          <IconRefresh className="size-5 animate-spin text-primary" aria-hidden="true" />
          <span>Extracting Markdown for {paper.id} ({selectedVersion})…</span>
        </div>
      );
    }

    if (markdownError) {
      return (
        <div
          role="alert"
          className="rounded-lg border border-warning/30 bg-warning-soft p-3 text-xs text-warning space-y-2"
        >
          <div className="flex items-start gap-2">
            <IconAlertTriangle className="size-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{markdownError}</span>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              markdownCacheRef.current.delete(`${paper.id}::${selectedVersion}`);
              setMarkdownDoc(null);
              setReloadNonce((n) => n + 1);
            }}
          >
            Retry
          </Button>
        </div>
      );
    }

    if (!markdownDoc) {
      return null;
    }

    const showAll = !syncedSinglePage && markdownScope === 'all';
    const pagesToShow = showAll
      ? (Array.isArray(markdownDoc.pages) ? markdownDoc.pages : [])
      : currentMarkdownPage
        ? [currentMarkdownPage]
        : [];

    return (
      <div className="flex h-full min-h-0 flex-col rounded-lg border border-border bg-surface">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-background-subtle px-3 py-2 text-xs">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-foreground">
              {showAll ? `All ${markdownDoc.pageCount} pages` : `Page ${currentMarkdownPage?.pageNum ?? pageNum}`}
            </span>
            {!syncedSinglePage && (
              <div
                role="group"
                aria-label="Markdown scope"
                className="inline-flex rounded border border-border bg-surface p-0.5"
              >
                <button
                  type="button"
                  onClick={() => setMarkdownScope('page')}
                  aria-pressed={markdownScope === 'page'}
                  className={cn(
                    'rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer',
                    markdownScope === 'page'
                      ? 'bg-primary-soft text-primary'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  This page
                </button>
                <button
                  type="button"
                  onClick={() => setMarkdownScope('all')}
                  aria-pressed={markdownScope === 'all'}
                  className={cn(
                    'rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer',
                    markdownScope === 'all'
                      ? 'bg-primary-soft text-primary'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  All pages
                </button>
              </div>
            )}
          </div>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void handleCopyMarkdown()}
            className="h-7 px-2 text-xs"
          >
            {copiedMarkdown ? (
              <>
                <IconCheck className="size-3.5 text-success" aria-hidden="true" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <IconCopy className="size-3.5" aria-hidden="true" />
                <span>Copy Markdown</span>
              </>
            )}
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-6">
          {pagesToShow.map((pageEntry) => (
            <article key={pageEntry.pageNum} className="space-y-2.5">
              {showAll && (
                <div className="flex items-center justify-between border-b border-border pb-1">
                  <button
                    type="button"
                    onClick={() => {
                      goToPage(pageEntry.pageNum);
                      setMarkdownScope('page');
                    }}
                    className="font-mono text-xs font-semibold text-primary hover:underline cursor-pointer"
                  >
                    Page {pageEntry.pageNum}
                  </button>
                  {pageEntry.lowText && (
                    <Badge variant="outline" className="text-[10px]">
                      Low text{pageEntry.hasImages ? ' • images detected' : ''}
                    </Badge>
                  )}
                </div>
              )}

              {pageEntry.lowText && !showAll && (
                <div className="rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning">
                  This page has minimal extractable text
                  {pageEntry.hasImages ? ' and appears to contain images/scans' : ''}.
                  Switch to PDF view to inspect figures or scanned equations.
                </div>
              )}

              {pageEntry.markdown ? (
                <MarkdownView
                  markdown={pageEntry.markdown}
                  highlightTerms={highlightTerms}
                />
              ) : (
                <p className="text-xs italic text-muted-foreground">
                  No extractable text on this page.
                </p>
              )}
            </article>
          ))}
        </div>
      </div>
    );
  };

  return (
    <section
      aria-label={`Embedded PDF reader for ${paper.id}`}
      className={cn(
        '@container flex h-full min-h-[420px] flex-col overflow-hidden rounded-lg border border-border bg-background-subtle',
        className,
      )}
    >
      {/* Reader Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          {isDownloaded && (
            <div
              role="group"
              aria-label="Document view mode"
              className="inline-flex rounded-md border border-border bg-background-subtle p-0.5"
            >
              <button
                type="button"
                onClick={() => setViewMode('pdf')}
                aria-pressed={viewMode === 'pdf'}
                className={cn(
                  'inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium cursor-pointer',
                  viewMode === 'pdf'
                    ? 'bg-surface text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <IconFileTypePdf className="size-3" aria-hidden="true" />
                <span>PDF</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('markdown')}
                aria-pressed={viewMode === 'markdown'}
                className={cn(
                  'inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium cursor-pointer',
                  viewMode === 'markdown'
                    ? 'bg-surface text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <IconFileText className="size-3" aria-hidden="true" />
                <span>Markdown</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('side-by-side')}
                aria-pressed={viewMode === 'side-by-side'}
                className={cn(
                  'inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium cursor-pointer',
                  viewMode === 'side-by-side'
                    ? 'bg-surface text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <IconLayoutColumns className="size-3" aria-hidden="true" />
                <span>Side-by-Side</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('ocr')}
                aria-pressed={viewMode === 'ocr'}
                className={cn(
                  'inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium cursor-pointer',
                  viewMode === 'ocr'
                    ? 'bg-surface text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <IconScan className="size-3" aria-hidden="true" />
                <span>OCR</span>
                {currentMarkdownPage?.lowText && (
                  <span
                    className="size-1.5 rounded-full bg-warning"
                    aria-label="Low text page detected"
                  />
                )}
              </button>
            </div>
          )}

          {isDownloaded && (viewMode !== 'pdf' || engine === 'pdfjs') && (
            <>
              <Button
                size="icon"
                variant="outline"
                disabled={pageNum <= 1 || numPages === 0}
                onClick={() => goToPage(pageNum - 1)}
                aria-label="Previous PDF page"
              >
                <IconChevronLeft className="size-4" aria-hidden="true" />
              </Button>
              <div className="flex items-center gap-1">
                <label htmlFor="pdf-page-input" className="visually-hidden">
                  PDF page number
                </label>
                <Input
                  id="pdf-page-input"
                  type="number"
                  min={1}
                  max={Math.max(1, numPages)}
                  value={pageInput}
                  onChange={(e) => setPageInput(e.target.value)}
                  onBlur={commitPageInput}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitPageInput();
                    }
                  }}
                  disabled={numPages === 0}
                  className="h-8 w-14 px-2 text-center font-mono text-xs"
                />
                <span className="text-muted-foreground whitespace-nowrap">
                  / {numPages || '—'}
                </span>
              </div>
              <Button
                size="icon"
                variant="outline"
                disabled={numPages === 0 || pageNum >= numPages}
                onClick={() => goToPage(pageNum + 1)}
                aria-label="Next PDF page"
              >
                <IconChevronRight className="size-4" aria-hidden="true" />
              </Button>
            </>
          )}

          {isDownloaded && viewMode !== 'markdown' && engine === 'pdfjs' && (
            <>
              <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />

              <Button
                size="icon"
                variant="outline"
                disabled={scale <= 0.5 || !pdfDoc}
                onClick={() =>
                  setScale((s) => Math.max(0.5, Number((s - 0.2).toFixed(2))))
                }
                aria-label="Zoom out PDF"
              >
                <IconZoomOut className="size-4" aria-hidden="true" />
              </Button>
              <span className="min-w-11 text-center font-mono text-foreground">
                {Math.round(scale * 100)}%
              </span>
              <Button
                size="icon"
                variant="outline"
                disabled={scale >= 3 || !pdfDoc}
                onClick={() =>
                  setScale((s) => Math.min(3, Number((s + 0.2).toFixed(2))))
                }
                aria-label="Zoom in PDF"
              >
                <IconZoomIn className="size-4" aria-hidden="true" />
              </Button>
              <Button
                size="icon"
                variant="outline"
                disabled={!pdfDoc}
                onClick={() => void handleFitWidth()}
                aria-label="Fit PDF page to width"
                title="Fit width"
              >
                <IconArrowAutofitWidth className="size-4" aria-hidden="true" />
              </Button>
            </>
          )}

          {isDownloaded && highlightTerms.length > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full border border-warning/40 bg-warning-soft px-2 py-0.5 text-[11px] font-medium text-warning">
              <span>
                Highlighting: {highlightTerms.slice(0, 2).join(', ')}
                {highlightBoxes.length > 0 ? ` (${highlightBoxes.length})` : ''}
              </span>
              <button
                type="button"
                onClick={() => {
                  setActiveHighlightQuery('');
                  setHighlightBoxes([]);
                }}
                aria-label="Clear PDF highlights"
                className="hover:text-foreground cursor-pointer"
              >
                <IconX className="size-3" aria-hidden="true" />
              </button>
            </span>
          )}

          {isDownloaded && (
            <Badge variant="success" className="font-mono text-[11px]">
              <IconCheck className="size-3" aria-hidden="true" />
              <span>
                Stored locally
                {localStatus?.sizeBytes !== null &&
                localStatus?.sizeBytes !== undefined
                  ? ` (${formatBytes(localStatus.sizeBytes)})`
                  : ''}
              </span>
            </Badge>
          )}

          {!isDownloaded && !checkingLocal && (
            <Badge variant="outline" className="font-mono text-[11px]">
              Not downloaded locally
            </Badge>
          )}

          {isDownloaded && viewMode === 'pdf' && engine === 'native' && (
            <Badge variant="outline" className="font-mono text-[11px]">
              Browser native PDF viewer
            </Badge>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {paper.versions && paper.versions.length > 1 && (
            <div className="flex items-center gap-1">
              <label htmlFor="pdf-version-select" className="visually-hidden">
                PDF version
              </label>
              <select
                id="pdf-version-select"
                value={selectedVersion}
                onChange={(e) => setSelectedVersion(e.target.value)}
                aria-label="Select paper version"
                className="h-8 rounded-md border border-border-strong bg-surface px-2 font-mono text-xs text-foreground cursor-pointer"
              >
                {paper.versions.map((v) => (
                  <option key={v.version} value={v.version}>
                    {v.version}
                  </option>
                ))}
              </select>
            </div>
          )}

          <label htmlFor="pdf-source-select" className="visually-hidden">
            PDF source
          </label>
          <select
            id="pdf-source-select"
            value={source}
            onChange={(e) => setSource(e.target.value as PdfSource)}
            aria-label="Select PDF source"
            className="h-8 rounded-md border border-border-strong bg-surface px-2 text-xs text-foreground cursor-pointer"
          >
            <option value="auto">Auto source</option>
            <option value="arxiv">arXiv.org</option>
            <option value="gcs">GCS Bucket</option>
          </select>

          {isDownloaded && viewMode === 'pdf' && (
            <div
              role="group"
              aria-label="PDF viewer engine"
              className="inline-flex rounded-md border border-border bg-background-subtle p-0.5"
            >
              <button
                type="button"
                onClick={() => setEngine('pdfjs')}
                aria-pressed={engine === 'pdfjs'}
                className={cn(
                  'rounded px-2 py-1 text-[11px] font-medium cursor-pointer',
                  engine === 'pdfjs'
                    ? 'bg-surface text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                PDF.js
              </button>
              <button
                type="button"
                onClick={() => setEngine('native')}
                aria-pressed={engine === 'native'}
                className={cn(
                  'rounded px-2 py-1 text-[11px] font-medium cursor-pointer',
                  engine === 'native'
                    ? 'bg-surface text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                Native
              </button>
            </div>
          )}

          {isDownloaded && (
            <Button asChild size="icon" variant="outline">
              <a
                href={localPdfUrl}
                download={`${paper.id.replace(/\//g, '_')}${selectedVersion}.pdf`}
                aria-label={`Save local PDF copy for ${paper.id}`}
                title="Save PDF file"
              >
                <IconDownload className="size-4" aria-hidden="true" />
              </a>
            </Button>
          )}
          <Button asChild size="icon" variant="outline">
            <a
              href={links.pdfUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Open PDF for ${paper.id} in new tab`}
              title="Open on arXiv"
            >
              <IconExternalLink className="size-4" aria-hidden="true" />
            </a>
          </Button>
        </div>
      </div>

      {/* Viewer Surface */}
      <div
        ref={viewportRef}
        className={cn(
          'relative flex-1 overflow-auto p-4',
          (viewMode === 'side-by-side' || viewMode === 'ocr') && isDownloaded
            ? 'grid grid-cols-1 @3xl:grid-cols-2 gap-4 min-h-0'
            : 'flex flex-col items-center justify-start',
        )}
      >
        {checkingLocal ? (
          <div
            role="status"
            className="my-auto flex flex-col items-center justify-center gap-2 py-16 text-sm text-muted-foreground"
          >
            <IconRefresh
              className="size-6 animate-spin text-primary"
              aria-hidden="true"
            />
            <span>
              Checking local storage for{' '}
              <span className="font-mono">{paper.id}</span> ({selectedVersion})...
            </span>
          </div>
        ) : !isDownloaded ? (
          <div className="my-auto max-w-md rounded-xl border border-border bg-surface p-6 text-center shadow-xs space-y-4">
            <div className="mx-auto flex size-12 items-center justify-center rounded-full bg-primary-soft text-primary">
              <IconFileTypePdf className="size-6" aria-hidden="true" />
            </div>
            <div className="space-y-1.5">
              <h3 className="text-base font-semibold text-foreground">
                PDF not downloaded locally
              </h3>
              <p className="text-xs text-muted-foreground leading-relaxed">
                Download <span className="font-mono">{paper.id}</span> (
                <span className="font-mono">{selectedVersion}</span>) to store it
                locally and open it directly in the embedded reader without
                re-downloading on future visits.
              </p>
            </div>

            {downloadError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning-soft p-3 text-left text-xs text-warning"
              >
                <IconAlertTriangle
                  className="size-4 shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <span className="break-words">{downloadError}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button
                size="default"
                disabled={downloading}
                onClick={() => void handleDownload()}
              >
                {downloading ? (
                  <>
                    <IconRefresh
                      className="size-4 animate-spin"
                      aria-hidden="true"
                    />
                    <span>Downloading...</span>
                  </>
                ) : (
                  <>
                    <IconDownload className="size-4" aria-hidden="true" />
                    <span>Download</span>
                  </>
                )}
              </Button>

              {downloadError && (
                <Button
                  size="default"
                  variant="secondary"
                  disabled={downloading}
                  onClick={() =>
                    setSource(source === 'gcs' ? 'arxiv' : 'gcs')
                  }
                >
                  Switch to {source === 'gcs' ? 'arXiv.org' : 'GCS Bucket'}
                </Button>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-center gap-2 border-t border-border pt-3">
              <Button asChild size="sm" variant="outline">
                <a
                  href={links.pdfUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Open on arXiv
                  <IconExternalLink className="size-3" aria-hidden="true" />
                </a>
              </Button>
              {links.gcsPdfHttpsUrl && (
                <Button asChild size="sm" variant="outline">
                  <a
                    href={links.gcsPdfHttpsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Open GCS PDF
                    <IconExternalLink className="size-3" aria-hidden="true" />
                  </a>
                </Button>
              )}
            </div>
          </div>
        ) : viewMode === 'markdown' ? (
          <div className="w-full max-w-4xl h-full min-h-0">
            {renderMarkdownPane(false)}
          </div>
        ) : viewMode === 'pdf' && engine === 'native' ? (
          <iframe
            title={`PDF document for ${paper.id}`}
            src={nativeIframeSrc}
            className="h-full w-full min-h-[480px] rounded border border-border bg-surface"
          />
        ) : (
          <>
            <div
              className={cn(
                'relative flex flex-col items-center',
                (viewMode === 'side-by-side' || viewMode === 'ocr') && 'overflow-auto min-h-0',
              )}
            >
              {error ? (
                <div
                  role="alert"
                  className="my-auto max-w-md rounded-xl border border-border bg-surface p-5 text-center shadow-xs space-y-3"
                >
                  <div className="mx-auto flex size-10 items-center justify-center rounded-full bg-warning-soft text-warning">
                    <IconAlertTriangle className="size-5" aria-hidden="true" />
                  </div>
                  <h3 className="text-sm font-semibold text-foreground">
                    Unable to render local PDF
                  </h3>
                  <p className="text-xs text-muted-foreground break-words">{error}</p>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    <Button
                      size="sm"
                      onClick={() => setReloadNonce((n) => n + 1)}
                    >
                      <IconRefresh className="size-3.5" aria-hidden="true" />
                      <span>Retry</span>
                    </Button>
                    <Button asChild size="sm" variant="outline">
                      <a
                        href={links.pdfUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Open on arXiv
                        <IconExternalLink className="size-3" aria-hidden="true" />
                      </a>
                    </Button>
                  </div>
                </div>
              ) : (
                <>
                  {loading && (
                    <div
                      role="status"
                      className="flex flex-col items-center justify-center gap-2 py-16 text-sm text-muted-foreground"
                    >
                      <IconRefresh
                        className="size-6 animate-spin text-primary"
                        aria-hidden="true"
                      />
                      <span>
                        Opening local PDF for{' '}
                        <span className="font-mono">{paper.id}</span> ({selectedVersion})...
                      </span>
                    </div>
                  )}
                  <div className={cn('relative inline-block max-w-full', loading && 'hidden')}>
                    <canvas
                      ref={canvasRef}
                      aria-label={`Page ${pageNum} of ${numPages || '?'} for ${paper.id}`}
                      className={cn(
                        'block max-w-full rounded bg-white shadow-md transition-opacity',
                        rendering && 'opacity-70',
                      )}
                    />
                    {highlightBoxes.map((box, idx) => (
                      <div
                        key={idx}
                        data-testid="pdf-highlight-box"
                        aria-hidden="true"
                        className="pointer-events-none absolute rounded-xs bg-yellow-300/45 ring-1 ring-amber-500/60"
                        style={{
                          left: `${box.leftPct}%`,
                          top: `${box.topPct}%`,
                          width: `${box.widthPct}%`,
                          height: `${box.heightPct}%`,
                        }}
                      />
                    ))}
                  </div>
                </>
              )}
            </div>

            {viewMode === 'side-by-side' && (
              <div className="min-h-[320px] h-full min-w-0">
                {renderMarkdownPane(true)}
              </div>
            )}

            {viewMode === 'ocr' && (
              <div className="min-h-[320px] h-full min-w-0">
                <OcrWorkspace
                  catalogueId="arxiv"
                  itemId={paper.id}
                  version={selectedVersion}
                  pageNum={pageNum}
                  initialMarkdown={currentMarkdownPage?.markdown ?? ''}
                  lowText={currentMarkdownPage?.lowText}
                  hasImages={currentMarkdownPage?.hasImages}
                  onCapturePageImage={() => {
                    const canvas = canvasRef.current;
                    if (!canvas || canvas.width === 0 || canvas.height === 0) {
                      return null;
                    }
                    return canvas.toDataURL('image/png');
                  }}
                  onSaved={(savedMarkdown) => {
                    const cacheKey = `${paper.id}::${selectedVersion}`;
                    markdownCacheRef.current.delete(cacheKey);
                    setMarkdownDoc((prev) => {
                      const nextPage = {
                        pageNum,
                        markdown: savedMarkdown,
                        charCount: savedMarkdown.length,
                        lowText: false,
                        hasImages: false,
                      };
                      const basePages = Array.isArray(prev?.pages) ? prev.pages : [];
                      const exists = basePages.some((p) => p.pageNum === pageNum);
                      const updatedPages = exists
                        ? basePages.map((p) => (p.pageNum === pageNum ? { ...p, ...nextPage } : p))
                        : [...basePages, nextPage].sort((a, b) => a.pageNum - b.pageNum);
                      const nextDoc: DocumentMarkdownResponse = {
                        catalogueId: prev?.catalogueId ?? 'arxiv',
                        itemId: prev?.itemId ?? paper.id,
                        canonicalId: prev?.canonicalId ?? `arxiv:${paper.id}`,
                        version: prev?.version ?? selectedVersion,
                        pageCount: Math.max(prev?.pageCount ?? numPages, pageNum),
                        pages: updatedPages,
                        fullMarkdown: updatedPages.map((p) => p.markdown).join('\n\n'),
                      };
                      markdownCacheRef.current.set(cacheKey, nextDoc);
                      return nextDoc;
                    });
                  }}
                  onNotify={onNotify}
                />
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
