import { IconChevronLeft, IconChevronRight } from '@tabler/icons-react';
import { Button } from '@/components/ui/button';

export interface PaginationBarProps {
  page: number;
  pageSize: number;
  total: number | null;
  hasMore: boolean;
  partial: boolean;
  queryTimeMs: number;
  onPageChange: (nextPage: number) => void;
  onPageSizeChange: (nextSize: number) => void;
}

export function PaginationBar({
  page,
  pageSize,
  total,
  hasMore,
  partial,
  queryTimeMs,
  onPageChange,
  onPageSizeChange,
}: PaginationBarProps) {
  const totalPages = total !== null ? Math.max(1, Math.ceil(total / pageSize)) : null;

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface px-4 py-2.5 text-sm">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>
          Page <strong className="text-foreground">{page}</strong>
          {totalPages !== null ? (
            <>
              {' '}
              of <strong className="text-foreground">{totalPages.toLocaleString('en-US')}</strong>
            </>
          ) : null}
        </span>
        {total !== null && (
          <span>
            • <strong className="text-foreground">{total.toLocaleString('en-US')}</strong>{' '}
            {total === 1 ? 'paper' : 'papers'}
          </span>
        )}
        {partial && (
          <span className="text-warning font-medium">
            • Partial scan while index builds
          </span>
        )}
        <span className="font-mono">• {queryTimeMs} ms</span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="page-size-select" className="text-xs text-muted-foreground">
          Per page
        </label>
        <select
          id="page-size-select"
          value={pageSize}
          onChange={(e) => onPageSizeChange(Number(e.target.value))}
          className="h-8 rounded-md border border-border-strong bg-surface px-2 text-xs text-foreground cursor-pointer"
        >
          <option value={10}>10</option>
          <option value={20}>20</option>
          <option value={50}>50</option>
        </select>

        <Button
          size="sm"
          variant="outline"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          aria-label="Previous page"
        >
          <IconChevronLeft className="size-4" aria-hidden="true" />
          <span>Previous</span>
        </Button>

        <Button
          size="sm"
          variant="outline"
          disabled={!hasMore}
          onClick={() => onPageChange(page + 1)}
          aria-label="Next page"
        >
          <span>Next</span>
          <IconChevronRight className="size-4" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}
