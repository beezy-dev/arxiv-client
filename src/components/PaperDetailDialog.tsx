import { useEffect, useMemo, useRef, useState } from 'react';
import {
  IconArrowLeft,
  IconCheck,
  IconCopy,
  IconExternalLink,
  IconFileTypePdf,
  IconLayoutColumns,
  IconNotes,
  IconPlus,
  IconSparkles,
  IconX,
} from '@tabler/icons-react';
import type { ArxivPaper } from '../../server/types.ts';
import {
  cleanTextWhitespace,
  formatDateShort,
  getArxivLinks,
  getCategoryLabel,
  splitCategories,
} from '@/lib/arxiv';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { MathText } from '@/components/MathText';
import { PdfReader } from '@/components/PdfReader';
import { ReaderShell, type ReaderVariant } from '@/components/ReaderShell';
import { cn } from '@/lib/utils';

export type DialogLayoutMode = 'split' | 'metadata' | 'pdf';

export interface PaperDetailDialogProps {
  paper: ArxivPaper | null;
  initialLayout?: DialogLayoutMode;
  initialPage?: number;
  initialVersion?: string;
  highlightQuery?: string;
  isSelected: boolean;
  onToggleSelect: (paper: ArxivPaper) => void;
  onSelectCategory: (category: string) => void;
  onClose: () => void;
  onNotify: (message: string) => void;
  onDownloaded?: (paper: ArxivPaper) => void;
  onFindSimilar?: (paper: ArxivPaper) => void;
  variant?: ReaderVariant;
}

export function PaperDetailDialog({
  paper,
  initialLayout = 'split',
  initialPage,
  initialVersion,
  highlightQuery,
  isSelected,
  onToggleSelect,
  onSelectCategory,
  onClose,
  onNotify,
  onDownloaded,
  onFindSimilar,
  variant = 'dialog',
}: PaperDetailDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const closeReader = () => {
    if (variant === 'inline') {
      onClose();
    } else {
      dialogRef.current?.close();
    }
  };
  const [layout, setLayout] = useState<DialogLayoutMode>(initialLayout);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    setLayout(initialLayout);
  }, [initialLayout, paper]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (paper && !dialog.open) {
      dialog.showModal();
    } else if (!paper && dialog.open) {
      dialog.close();
    }
  }, [paper]);

  // Fallback light-dismiss for browsers without <dialog closedby="any">
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) {
      return;
    }

    const outside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };

    let pressedOutside = false;
    const onDown = (e: PointerEvent) => {
      pressedOutside = outside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && outside(e)) {
        dialog.close();
      }
      pressedOutside = false;
    };

    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  const links = useMemo(
    () => (paper ? getArxivLinks(paper) : null),
    [paper],
  );
  const categories = useMemo(
    () => (paper ? splitCategories(paper.categories) : []),
    [paper],
  );

  const gsutilSingleCmd = links?.gcsPdfUri
    ? `gsutil cp ${links.gcsPdfUri} ./a_local_directory/`
    : null;

  const copyText = async (key: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      onNotify(`Copied ${label} to clipboard`);
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      onNotify(`Could not copy ${label}`);
    }
  };

  return (
    <ReaderShell
      variant={variant}
      open={Boolean(paper)}
      dialogRef={dialogRef}
      labelledBy="paper-detail-title"
      onDialogClose={onClose}
      dialogClassName="w-[96vw] max-w-[1440px] h-[92vh] max-h-[92vh] overflow-hidden"
    >
      {paper && links && (
        <div className="@container flex h-full flex-col bg-surface text-foreground">
          {/* Header */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-background-subtle px-4 py-3 sm:px-5">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span className="font-mono font-semibold text-primary">
                  arXiv:{paper.id}
                </span>
                {paper.update_date && (
                  <span>Updated {formatDateShort(paper.update_date)}</span>
                )}
                {paper.versions?.length > 0 && (
                  <Badge variant="outline" className="font-mono text-[11px]">
                    {paper.versions.length}{' '}
                    {paper.versions.length === 1 ? 'version' : 'versions'}
                  </Badge>
                )}
              </div>
              <h1
                id="paper-detail-title"
                className="mt-1 font-serif text-base sm:text-lg font-semibold leading-snug text-foreground line-clamp-2"
              >
                <MathText text={cleanTextWhitespace(paper.title)} />
              </h1>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div
                role="group"
                aria-label="Article dialog layout"
                className="inline-flex rounded-lg border border-border bg-surface p-0.5"
              >
                <button
                  type="button"
                  onClick={() => setLayout('split')}
                  aria-pressed={layout === 'split'}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer min-h-7',
                    layout === 'split'
                      ? 'bg-primary-soft text-primary'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <IconLayoutColumns className="size-3.5" aria-hidden="true" />
                  <span>Split</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLayout('metadata')}
                  aria-pressed={layout === 'metadata'}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer min-h-7',
                    layout === 'metadata'
                      ? 'bg-primary-soft text-primary'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <IconNotes className="size-3.5" aria-hidden="true" />
                  <span>Metadata</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLayout('pdf')}
                  aria-pressed={layout === 'pdf'}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer min-h-7',
                    layout === 'pdf'
                      ? 'bg-primary-soft text-primary'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <IconFileTypePdf className="size-3.5" aria-hidden="true" />
                  <span>PDF</span>
                </button>
              </div>

              {onFindSimilar && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => onFindSimilar(paper)}
                >
                  <IconSparkles className="size-3.5" aria-hidden="true" />
                  <span>Find Similar</span>
                </Button>
              )}

              <Button
                variant={isSelected ? 'soft' : 'outline'}
                size="sm"
                onClick={() => onToggleSelect(paper)}
              >
                {isSelected ? (
                  <>
                    <IconCheck className="size-3.5" aria-hidden="true" />
                    <span>In Bulk Queue</span>
                  </>
                ) : (
                  <>
                    <IconPlus className="size-3.5" aria-hidden="true" />
                    <span>Bulk Queue</span>
                  </>
                )}
              </Button>

              <Button
                variant="outline"
                size="icon"
                autoFocus
                onClick={closeReader}
                aria-label={variant === 'inline' ? 'Back to results' : 'Close paper details'}
              >
                {variant === 'inline' ? (
                  <IconArrowLeft className="size-4" aria-hidden="true" />
                ) : (
                  <IconX className="size-4" aria-hidden="true" />
                )}
              </Button>
            </div>
          </div>

          {/* Body */}
          <div
            className={cn(
              'flex-1 overflow-hidden p-3 sm:p-4 grid gap-4 min-h-0',
              layout === 'split' && 'grid-cols-1 @4xl:grid-cols-[minmax(320px,430px)_1fr]',
              layout === 'metadata' && 'grid-cols-1',
              layout === 'pdf' && 'grid-cols-1',
            )}
          >
            {/* Metadata Pane */}
            {layout !== 'pdf' && (
              <div className="overflow-y-auto pr-1 space-y-4">
                <section className="space-y-2">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Authors
                  </h2>
                  <p className="text-sm text-foreground leading-relaxed">
                    {cleanTextWhitespace(paper.authors)}
                  </p>
                  {paper.authors_parsed && paper.authors_parsed.length > 0 && (
                    <p className="text-xs text-muted-foreground">
                      {paper.authors_parsed.length} parsed{' '}
                      {paper.authors_parsed.length === 1 ? 'author' : 'authors'}
                    </p>
                  )}
                </section>

                <Separator />

                <section className="space-y-2">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Abstract
                  </h2>
                  <div className="text-sm leading-relaxed text-foreground/95">
                    <MathText text={cleanTextWhitespace(paper.abstract)} />
                  </div>
                </section>

                <Separator />

                <section className="space-y-2">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Categories
                  </h2>
                  <div className="flex flex-wrap gap-1.5">
                    {categories.map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => {
                          onSelectCategory(cat);
                          closeReader();
                        }}
                        className="rounded-full border border-border bg-background-subtle px-2.5 py-0.5 text-xs hover:border-primary hover:text-primary transition-colors cursor-pointer"
                      >
                        <span className="font-mono font-semibold">{cat}</span>
                        {getCategoryLabel(cat) !== cat && (
                          <span className="ml-1 text-muted-foreground">
                            — {getCategoryLabel(cat)}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                </section>

                <Separator />

                <section className="space-y-2">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Bibliographic Metadata
                  </h2>
                  <dl className="grid grid-cols-[120px_1fr] gap-y-2 gap-x-3 text-xs">
                    <dt className="font-medium text-muted-foreground">arXiv ID</dt>
                    <dd className="font-mono text-foreground">{paper.id}</dd>

                    <dt className="font-medium text-muted-foreground">Submitter</dt>
                    <dd className="text-foreground">{paper.submitter || '—'}</dd>

                    <dt className="font-medium text-muted-foreground">Comments</dt>
                    <dd className="text-foreground">
                      {paper.comments ? cleanTextWhitespace(paper.comments) : '—'}
                    </dd>

                    <dt className="font-medium text-muted-foreground">Journal ref</dt>
                    <dd className="text-foreground">{paper['journal-ref'] || '—'}</dd>

                    <dt className="font-medium text-muted-foreground">DOI</dt>
                    <dd>
                      {links.doiUrl && paper.doi ? (
                        <a
                          href={links.doiUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-mono text-primary hover:underline"
                        >
                          <span>{paper.doi}</span>
                          <IconExternalLink className="size-3" aria-hidden="true" />
                        </a>
                      ) : (
                        '—'
                      )}
                    </dd>

                    <dt className="font-medium text-muted-foreground">Report no.</dt>
                    <dd className="font-mono text-foreground">{paper['report-no'] || '—'}</dd>

                    <dt className="font-medium text-muted-foreground">License</dt>
                    <dd className="break-all text-foreground">
                      {paper.license ? (
                        <a
                          href={paper.license}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-primary hover:underline"
                        >
                          {paper.license}
                        </a>
                      ) : (
                        '—'
                      )}
                    </dd>

                    <dt className="font-medium text-muted-foreground">Update date</dt>
                    <dd className="font-mono text-foreground">{paper.update_date || '—'}</dd>
                  </dl>
                </section>

                <Separator />

                <section className="space-y-2">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Version History
                  </h2>
                  {paper.versions && paper.versions.length > 0 ? (
                    <ol className="space-y-1.5 text-xs">
                      {paper.versions.map((v) => (
                        <li
                          key={v.version}
                          className="flex items-center justify-between gap-2 rounded-md border border-border bg-background-subtle px-2.5 py-1.5"
                        >
                          <span className="font-mono font-semibold text-primary">
                            {v.version}
                          </span>
                          <span className="text-muted-foreground">{v.created}</span>
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <p className="text-xs text-muted-foreground">No version entries recorded.</p>
                  )}
                </section>

                <Separator />

                <section className="space-y-2.5 pb-4">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Direct &amp; Bulk Access
                  </h2>
                  <div className="flex flex-wrap gap-2">
                    <Button asChild size="sm">
                      <a href={links.absUrl} target="_blank" rel="noopener noreferrer">
                        arXiv Abstract
                        <IconExternalLink className="size-3.5" aria-hidden="true" />
                      </a>
                    </Button>
                    <Button asChild size="sm" variant="secondary">
                      <a href={links.pdfUrl} target="_blank" rel="noopener noreferrer">
                        arXiv PDF
                        <IconExternalLink className="size-3.5" aria-hidden="true" />
                      </a>
                    </Button>
                    {links.gcsPdfHttpsUrl && (
                      <Button asChild size="sm" variant="outline">
                        <a
                          href={links.gcsPdfHttpsUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          GCS HTTPS PDF
                          <IconExternalLink className="size-3.5" aria-hidden="true" />
                        </a>
                      </Button>
                    )}
                  </div>

                  {gsutilSingleCmd && (
                    <div className="rounded-md border border-border bg-background-subtle p-2.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-muted-foreground">
                          gsutil command
                        </span>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            void copyText('gsutil', gsutilSingleCmd, 'gsutil command')
                          }
                          className="h-7 px-2 text-xs"
                        >
                          {copiedKey === 'gsutil' ? (
                            <>
                              <IconCheck className="size-3.5 text-success" aria-hidden="true" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <IconCopy className="size-3.5" aria-hidden="true" />
                              <span>Copy</span>
                            </>
                          )}
                        </Button>
                      </div>
                      <pre className="overflow-x-auto font-mono text-[11px] text-foreground">
                        {gsutilSingleCmd}
                      </pre>
                    </div>
                  )}
                </section>
              </div>
            )}

            {/* Embedded PDF Reader Pane */}
            {layout !== 'metadata' && (
              <div className="min-h-0 h-full">
                <PdfReader
                  paper={paper}
                  initialPage={initialPage}
                  initialVersion={initialVersion}
                  highlightQuery={highlightQuery}
                  onNotify={onNotify}
                  onDownloaded={onDownloaded}
                  className="h-full"
                />
              </div>
            )}
          </div>
        </div>
      )}
    </ReaderShell>
  );
}
