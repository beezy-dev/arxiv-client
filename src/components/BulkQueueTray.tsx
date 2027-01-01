import { useState } from 'react';
import {
  IconChevronDown,
  IconChevronUp,
  IconCloudDownload,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import type { ArxivPaper } from '../../server/types.ts';
import { cleanTextWhitespace } from '@/lib/arxiv';
import { Button } from '@/components/ui/button';

export interface BulkQueueTrayProps {
  papers: ArxivPaper[];
  onInspect: (paper: ArxivPaper) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
  onOpenGcsSettings: () => void;
}

/** Persistent Library tray for the arXiv bulk GCS download queue. */
export function BulkQueueTray({
  papers,
  onInspect,
  onRemove,
  onClear,
  onOpenGcsSettings,
}: BulkQueueTrayProps) {
  const [expanded, setExpanded] = useState(false);

  if (papers.length === 0) return null;

  return (
    <section
      aria-label="Bulk download queue"
      className="rounded-md border border-primary/40 bg-surface px-3 py-2 space-y-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          aria-controls="bulk-queue-drawer-list"
          className="inline-flex items-center gap-2 text-xs font-semibold text-foreground hover:text-primary cursor-pointer"
        >
          <IconCloudDownload className="size-4 text-primary" aria-hidden="true" />
          <span>
            Queue{' '}
            <span className="font-mono text-primary">({papers.length})</span>
          </span>
          {expanded ? (
            <IconChevronUp className="size-3.5 text-muted-foreground" aria-hidden="true" />
          ) : (
            <IconChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
          )}
        </button>

        <div className="flex items-center gap-1.5">
          <Button size="sm" variant="soft" onClick={onOpenGcsSettings}>
            <span>GCS commands</span>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={onClear}
            aria-label="Clear bulk queue"
          >
            <IconTrash className="size-3.5 text-destructive" aria-hidden="true" />
            <span>Clear</span>
          </Button>
        </div>
      </div>

      {expanded && (
        <ul
          id="bulk-queue-drawer-list"
          className="max-h-48 space-y-1 overflow-y-auto border-t border-border pt-2"
        >
          {papers.map((paper) => (
            <li
              key={paper.id}
              className="flex items-center justify-between gap-2 rounded-md border border-border bg-background-subtle px-2.5 py-1.5 text-xs"
            >
              <button
                type="button"
                onClick={() => onInspect(paper)}
                className="min-w-0 flex-1 text-left hover:text-primary cursor-pointer"
              >
                <span className="font-mono text-[11px] text-primary mr-2">
                  {paper.id}
                </span>
                <span className="text-foreground truncate">
                  {cleanTextWhitespace(paper.title)}
                </span>
              </button>
              <button
                type="button"
                onClick={() => onRemove(paper.id)}
                aria-label={`Remove ${paper.id} from queue`}
                className="rounded p-1 text-muted-foreground hover:bg-surface-hover hover:text-foreground cursor-pointer shrink-0"
              >
                <IconX className="size-3.5" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
