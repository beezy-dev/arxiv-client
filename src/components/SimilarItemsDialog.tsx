import { useEffect, useRef, useState } from 'react';
import {
  IconBook2,
  IconRefresh,
  IconSparkles,
  IconX,
} from '@tabler/icons-react';
import type {
  CatalogueId,
  LibraryItem,
  SimilarItemsResponse,
} from '../../server/types.ts';
import { fetchSimilarItems } from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface SimilarItemsDialogProps {
  source: {
    catalogueId: CatalogueId;
    itemId: string;
    title?: string;
  } | null;
  onClose: () => void;
  onOpenItem: (item: LibraryItem, pageNum?: number) => void;
  onHopSimilar: (item: LibraryItem) => void;
  onConfigureEmbeddings: () => void;
}

const TARGET_PILLS: Array<{ id: 'all' | 'arxiv' | 'gutenberg' | 'personal'; label: string }> = [
  { id: 'all', label: 'All Catalogues' },
  { id: 'arxiv', label: 'arXiv' },
  { id: 'gutenberg', label: 'Gutenberg' },
  { id: 'personal', label: 'Personal' },
];

export function SimilarItemsDialog({
  source,
  onClose,
  onOpenItem,
  onHopSimilar,
  onConfigureEmbeddings,
}: SimilarItemsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [targetFilter, setTargetFilter] = useState<'all' | 'arxiv' | 'gutenberg' | 'personal'>('all');
  const [data, setData] = useState<SimilarItemsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (source && !dialog.open) {
      dialog.showModal();
    } else if (!source && dialog.open) {
      dialog.close();
    }
  }, [source]);

  useEffect(() => {
    if (!source) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    fetchSimilarItems(
      source.catalogueId,
      source.itemId,
      {
        sources: targetFilter === 'all' ? undefined : [targetFilter],
        limit: 20,
      },
      controller.signal,
    )
      .then((res) => {
        setData(res);
        setLoading(false);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Failed to load similar items.');
        setLoading(false);
      });
    return () => controller.abort();
  }, [source?.catalogueId, source?.itemId, targetFilter]);

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="similar-items-title"
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
      className="w-[94vw] max-w-[920px] max-h-[86vh] overflow-hidden"
    >
      {source && (
        <div className="flex max-h-[86vh] flex-col bg-surface text-foreground">
          <div className="flex items-start justify-between gap-3 border-b border-border bg-background-subtle px-5 py-3.5">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <IconSparkles className="size-4 text-primary" aria-hidden="true" />
                <span className="font-mono font-semibold text-primary">
                  {source.catalogueId}:{source.itemId}
                </span>
                {data && (
                  <>
                    <Badge variant="outline" className="font-mono text-[10px]">
                      {data.modelSlug} ({data.dims}d)
                    </Badge>
                    <span className="font-mono text-[11px]">{data.queryTimeMs} ms</span>
                  </>
                )}
              </div>
              <h1 id="similar-items-title" className="text-base font-semibold leading-snug line-clamp-1">
                Similar to: {data?.source.title ?? source.title ?? source.itemId}
              </h1>
            </div>

            <Button
              size="icon"
              variant="outline"
              autoFocus
              onClick={() => dialogRef.current?.close()}
              aria-label="Close similar items"
            >
              <IconX className="size-4" aria-hidden="true" />
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 border-b border-border px-5 py-2.5">
            {TARGET_PILLS.map((pill) => (
              <button
                key={pill.id}
                type="button"
                aria-pressed={targetFilter === pill.id}
                onClick={() => setTargetFilter(pill.id)}
                className={cn(
                  'rounded-full border px-3 py-1 text-xs font-medium transition-colors cursor-pointer',
                  targetFilter === pill.id
                    ? 'border-primary bg-primary-soft text-primary font-semibold'
                    : 'border-border bg-background-subtle text-muted-foreground hover:text-foreground',
                )}
              >
                {pill.label}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-5 space-y-3">
            {loading && (
              <div role="status" className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
                <IconRefresh className="size-4 animate-spin text-primary" aria-hidden="true" />
                <span>Scanning stored vectors…</span>
              </div>
            )}

            {error && (
              <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive-soft p-3 text-xs text-destructive">
                {error}
              </div>
            )}

            {!loading && !error && data && data.items.length === 0 && (
              <div className="rounded-xl border border-dashed border-border-strong bg-background-subtle/50 p-8 text-center space-y-3">
                <p className="text-sm font-medium text-foreground">
                  {data.error ?? 'No similar items found in the selected catalogue.'}
                </p>
                <p className="text-xs text-muted-foreground">
                  Find Similar reads vectors directly from your local model store without re-embedding.
                </p>
                <Button
                  size="sm"
                  onClick={() => {
                    dialogRef.current?.close();
                    onConfigureEmbeddings();
                  }}
                >
                  Configure Embeddings
                </Button>
              </div>
            )}

            {!loading && !error && data && data.items.length > 0 && (
              <ol className="space-y-2.5">
                {data.items.map((hit, idx) => (
                  <li
                    key={hit.item.canonicalId}
                    className="rounded-lg border border-border bg-background-subtle/40 p-3.5 hover:border-border-strong transition-colors space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="font-mono text-muted-foreground">#{idx + 1}</span>
                        <Badge
                          variant={
                            hit.item.catalogueId === 'gutenberg'
                              ? 'info'
                              : hit.item.catalogueId === 'personal'
                                ? 'success'
                                : 'secondary'
                          }
                          className="text-[10px]"
                        >
                          {hit.item.catalogueId}
                        </Badge>
                        <span className="font-mono text-muted-foreground">{hit.item.id}</span>
                      </div>
                      <Badge variant="success" className="font-mono text-[11px]">
                        {Math.round(hit.score * 100)}% match
                      </Badge>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        dialogRef.current?.close();
                        onOpenItem(hit.item, hit.bestPageNum);
                      }}
                      className="text-left text-sm font-semibold text-foreground hover:text-primary transition-colors cursor-pointer"
                    >
                      {hit.item.title}
                    </button>

                    <p className="text-xs text-muted-foreground line-clamp-1">
                      {hit.item.authors}
                    </p>

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <Button
                        size="sm"
                        onClick={() => {
                          dialogRef.current?.close();
                          onOpenItem(hit.item, hit.bestPageNum);
                        }}
                      >
                        <IconBook2 className="size-3.5" aria-hidden="true" />
                        <span>Open</span>
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => onHopSimilar(hit.item)}
                      >
                        <IconSparkles className="size-3.5" aria-hidden="true" />
                        <span>Find Similar</span>
                      </Button>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      )}
    </dialog>
  );
}
