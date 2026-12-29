import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  IconAlertTriangle,
  IconArrowAutofitWidth,
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
  IconDownload,
  IconExternalLink,
  IconFileTypePdf,
  IconRefresh,
  IconZoomIn,
  IconZoomOut,
} from '@tabler/icons-react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type {
  ArxivPaper,
  LocalPdfStatus,
  PdfSource,
} from '../../server/types.ts';
import {
  formatBytes,
  getArxivLinks,
  getLatestVersion,
  localProxyPdfUrl,
} from '@/lib/arxiv';
import { downloadPaperPdf, fetchPdfStatus } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfReaderProps {
  paper: ArxivPaper;
  onNotify?: (message: string) => void;
  onDownloaded?: (paper: ArxivPaper) => void;
  className?: string;
}

type ViewerEngine = 'pdfjs' | 'native';

export function PdfReader({ paper, onNotify, onDownloaded, className }: PdfReaderProps) {
  const latestVersion = useMemo(() => getLatestVersion(paper), [paper]);
  const [selectedVersion, setSelectedVersion] = useState<string>(latestVersion);
  const [source, setSource] = useState<PdfSource>('auto');
  const [engine, setEngine] = useState<ViewerEngine>('pdfjs');

  const [localStatus, setLocalStatus] = useState<LocalPdfStatus | null>(null);
  const [checkingLocal, setCheckingLocal] = useState<boolean>(true);
  const [downloading, setDownloading] = useState<boolean>(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState<number>(0);
  const [pageNum, setPageNum] = useState<number>(1);
  const [pageInput, setPageInput] = useState<string>('1');
  const [scale, setScale] = useState<number>(1.2);
  const [loading, setLoading] = useState<boolean>(false);
  const [rendering, setRendering] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState<number>(0);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setSelectedVersion(getLatestVersion(paper));
    setPageNum(1);
    setPageInput('1');
    setError(null);
    setDownloadError(null);
    setPdfDoc(null);
    setNumPages(0);
    setLocalStatus(null);
    setCheckingLocal(true);
  }, [paper]);

  const links = useMemo(
    () => getArxivLinks(paper, selectedVersion),
    [paper, selectedVersion],
  );

  const localPdfUrl = useMemo(
    () => localProxyPdfUrl(paper.id, { version: selectedVersion }),
    [paper.id, selectedVersion],
  );

  // Check whether this version is already stored locally (no network download)
  useEffect(() => {
    const controller = new AbortController();
    setCheckingLocal(true);
    setDownloadError(null);
    setError(null);
    setPdfDoc(null);
    setNumPages(0);
    setLocalStatus(null);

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

  // Only load into PDF.js once the file is confirmed stored locally
  useEffect(() => {
    if (!isDownloaded || engine !== 'pdfjs') {
      setLoading(false);
      return;
    }

    let cancelled = false;
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    let loadedDoc: pdfjsLib.PDFDocumentProxy | null = null;

    setLoading(true);
    setError(null);
    setPdfDoc(null);
    setNumPages(0);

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
  }, [isDownloaded, localPdfUrl, engine]);

  useEffect(() => {
    if (!isDownloaded || engine !== 'pdfjs' || !pdfDoc || !canvasRef.current) {
      return;
    }

    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;
    setRendering(true);

    pdfDoc
      .getPage(pageNum)
      .then((page) => {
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
        return renderTask.promise;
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
  }, [isDownloaded, pdfDoc, pageNum, scale, engine]);

  const handleDownload = useCallback(async () => {
    setDownloading(true);
    setDownloadError(null);
    setError(null);
    try {
      const saved = await downloadPaperPdf(paper.id, {
        source,
        version: selectedVersion,
      });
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
      const available = viewportRef.current.clientWidth - 32;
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
  }, [pdfDoc, pageNum]);

  const commitPageInput = () => {
    const parsed = Number(pageInput);
    if (Number.isFinite(parsed)) {
      goToPage(parsed);
    } else {
      setPageInput(String(pageNum));
    }
  };

  return (
    <section
      aria-label={`Embedded PDF reader for ${paper.id}`}
      className={cn(
        'flex h-full min-h-[420px] flex-col overflow-hidden rounded-lg border border-border bg-background-subtle',
        className,
      )}
    >
      {/* Reader Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          {isDownloaded && engine === 'pdfjs' && (
            <>
              <Button
                size="icon"
                variant="outline"
                disabled={pageNum <= 1 || loading || !pdfDoc}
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
                  disabled={!pdfDoc}
                  className="h-8 w-14 px-2 text-center font-mono text-xs"
                />
                <span className="text-muted-foreground whitespace-nowrap">
                  / {numPages || '—'}
                </span>
              </div>
              <Button
                size="icon"
                variant="outline"
                disabled={numPages === 0 || pageNum >= numPages || loading}
                onClick={() => goToPage(pageNum + 1)}
                aria-label="Next PDF page"
              >
                <IconChevronRight className="size-4" aria-hidden="true" />
              </Button>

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

          {isDownloaded && engine === 'native' && (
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

          {isDownloaded && (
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
        className="relative flex-1 overflow-auto p-4 flex flex-col items-center justify-start"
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
        ) : engine === 'native' ? (
          <iframe
            title={`PDF document for ${paper.id}`}
            src={localPdfUrl}
            className="h-full w-full min-h-[480px] rounded border border-border bg-surface"
          />
        ) : error ? (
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
          <div className="relative flex flex-col items-center">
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
            <canvas
              ref={canvasRef}
              aria-label={`Page ${pageNum} of ${numPages || '?'} for ${paper.id}`}
              className={cn(
                'max-w-full rounded bg-white shadow-md transition-opacity',
                loading && 'hidden',
                rendering && 'opacity-70',
              )}
            />
          </div>
        )}
      </div>
    </section>
  );
}
