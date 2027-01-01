import { useEffect, useRef, useState } from 'react';
import {
  IconBook2,
  IconCheck,
  IconExternalLink,
  IconMenu2,
  IconSparkles,
} from '@tabler/icons-react';
import type { LibraryItem, PassageMatch } from '../../server/types.ts';
import { getCategoryLabel } from '@/lib/arxiv';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { MathText } from '@/components/MathText';
import { renderHighlightedText } from '@/components/MarkdownView';

export interface LibraryItemTableProps {
  items: LibraryItem[];
  matchedPassages?: Record<string, PassageMatch[]>;
  onOpen: (item: LibraryItem) => void;
  onInspectPassage?: (item: LibraryItem, passage: PassageMatch) => void;
  onFindSimilar?: (item: LibraryItem) => void;
  onSelectTag?: (tag: string) => void;
}

const SOURCE_LABELS: Record<string, string> = {
  arxiv: 'arXiv',
  gutenberg: 'Gutenberg',
  personal: 'Personal',
};

function ItemRowMenu({
  item,
  onOpen,
  onFindSimilar,
}: {
  item: LibraryItem;
  onOpen: (item: LibraryItem) => void;
  onFindSimilar?: (item: LibraryItem) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={wrapRef} className="relative inline-block">
      <Button
        size="icon"
        variant="outline"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Actions for ${item.title}`}
        onClick={() => setOpen((v) => !v)}
        className="size-8"
      >
        <IconMenu2 className="size-4" aria-hidden="true" />
      </Button>
      {open && (
        <div
          role="menu"
          aria-label={`Actions for ${item.id}`}
          className="row-action-menu absolute right-0 top-9 z-40"
        >
          <div className="row-action-menu-list">
            <button
              type="button"
              role="menuitem"
              className="row-action-item"
              onClick={() => {
                setOpen(false);
                onOpen(item);
              }}
            >
              <IconBook2 className="size-4 text-primary" aria-hidden="true" />
              <span>Open reader</span>
            </button>
            {onFindSimilar && (
              <button
                type="button"
                role="menuitem"
                className="row-action-item"
                onClick={() => {
                  setOpen(false);
                  onFindSimilar(item);
                }}
              >
                <IconSparkles className="size-4 text-primary" aria-hidden="true" />
                <span>Find similar</span>
              </button>
            )}
            {item.externalUrl && (
              <a
                role="menuitem"
                href={item.externalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="row-action-item"
                onClick={() => setOpen(false)}
              >
                <IconExternalLink className="size-4 text-muted-foreground" aria-hidden="true" />
                <span>Open source</span>
              </a>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function LibraryItemTable({
  items,
  matchedPassages,
  onOpen,
  onInspectPassage,
  onFindSimilar,
  onSelectTag,
}: LibraryItemTableProps) {
  return (
    <div className="table-wrapper">
      <table className="arxiv-table library-item-table">
        <caption className="visually-hidden">
          Library items across catalogues
        </caption>
        <thead>
          <tr>
            <th scope="col">Source</th>
            <th scope="col">Title &amp; Authors</th>
            <th scope="col">Categories</th>
            <th scope="col">Format &amp; Date</th>
            <th scope="col" className="text-right">
              Actions
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const sourceLabel = SOURCE_LABELS[item.catalogueId] ?? item.catalogueId;
            const isArxiv = item.catalogueId === 'arxiv';
            const passages = matchedPassages?.[item.canonicalId];

            return (
              <tr key={item.canonicalId}>
                <th scope="row">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge
                      variant={
                        item.catalogueId === 'gutenberg'
                          ? 'info'
                          : item.catalogueId === 'personal'
                            ? 'success'
                            : 'secondary'
                      }
                      className="text-[11px]"
                    >
                      {sourceLabel}
                    </Badge>
                    {item.downloaded && (
                      <Badge variant="success" className="text-[10px]">
                        <IconCheck className="size-3" aria-hidden="true" />
                        <span>Local</span>
                      </Badge>
                    )}
                  </div>
                </th>

                <td className="max-w-md">
                  <button
                    type="button"
                    onClick={() => onOpen(item)}
                    className="text-left font-serif font-medium text-foreground hover:text-primary transition-colors cursor-pointer line-clamp-2"
                  >
                    {isArxiv ? <MathText text={item.title} /> : item.title}
                  </button>
                  {item.authors && (
                    <p className="mt-0.5 text-xs text-muted-foreground line-clamp-1">
                      {item.authors}
                    </p>
                  )}
                  {passages && passages.length > 0 && (
                    <div className="mt-1.5 space-y-1">
                      {passages.slice(0, 2).map((p, idx) => (
                        <button
                          key={`${p.pageNum}-${p.ordinal}-${idx}`}
                          type="button"
                          onClick={() => onInspectPassage?.(item, p)}
                          className="block w-full rounded border border-border bg-background-subtle px-2 py-1 text-left text-[11px] text-muted-foreground hover:border-primary hover:text-foreground cursor-pointer"
                        >
                          <span className="font-mono text-primary mr-1.5">
                            p.{p.pageNum}
                          </span>
                          <span>
                            {renderHighlightedText(
                              p.snippet || p.text,
                              p.matchedTerms,
                              `${item.canonicalId}-p-${idx}`,
                            )}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </td>

                <td className="max-w-[220px]">
                  <div className="flex flex-wrap gap-1">
                    {item.tags.slice(0, 4).map((tag) => {
                      const label = getCategoryLabel(tag);
                      return (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => onSelectTag?.(tag)}
                          title={label !== tag ? `${label} (${tag})` : label}
                          className="rounded border border-border bg-background-subtle px-1.5 py-0.5 text-[11px] font-normal text-foreground hover:border-primary hover:text-primary transition-colors cursor-pointer"
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </td>

                <td className="whitespace-nowrap">
                  <div className="flex flex-col gap-1 items-start">
                    <Badge variant="outline" className="font-mono text-[10px] uppercase">
                      {item.format}
                    </Badge>
                    {item.publishedDate && (
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {item.publishedDate}
                      </span>
                    )}
                  </div>
                </td>

                <td className="text-right">
                  <ItemRowMenu
                    item={item}
                    onOpen={onOpen}
                    onFindSimilar={onFindSimilar}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
