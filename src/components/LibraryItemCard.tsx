import {
  IconBook2,
  IconCheck,
  IconExternalLink,
  IconSparkles,
} from '@tabler/icons-react';
import type { LibraryItem, PassageMatch } from '../../server/types.ts';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ui/card';
import { MathText } from '@/components/MathText';
import { renderHighlightedText } from '@/components/MarkdownView';

export interface LibraryItemCardProps {
  item: LibraryItem;
  passages?: PassageMatch[];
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

export function LibraryItemCard({
  item,
  passages,
  onOpen,
  onInspectPassage,
  onFindSimilar,
  onSelectTag,
}: LibraryItemCardProps) {
  const sourceLabel = SOURCE_LABELS[item.catalogueId] ?? item.catalogueId;
  const isArxiv = item.catalogueId === 'arxiv';

  return (
    <Card className="flex flex-col transition-colors hover:border-border-strong">
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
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
            <Badge variant="outline" className="font-mono text-[11px] uppercase">
              {item.format}
            </Badge>
            <span className="font-mono text-[11px] text-muted-foreground truncate">
              {item.id}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {item.language && (
              <Badge variant="outline" className="font-mono text-[10px] uppercase">
                {item.language}
              </Badge>
            )}
            {item.downloaded && (
              <Badge variant="success" className="text-[10px]">
                <IconCheck className="size-3" aria-hidden="true" />
                <span>Local</span>
              </Badge>
            )}
          </div>
        </div>

        <h3 className="mt-1.5 font-serif text-base font-semibold leading-snug tracking-tight text-foreground">
          <button
            type="button"
            onClick={() => onOpen(item)}
            className="text-left hover:text-primary transition-colors cursor-pointer"
          >
            {isArxiv ? <MathText text={item.title} /> : item.title}
          </button>
        </h3>

        <p className="text-sm text-muted-foreground line-clamp-1">
          {item.authors}
          {item.publishedDate ? ` • ${item.publishedDate}` : ''}
        </p>
      </CardHeader>

      <CardContent className="flex-1 space-y-2.5 pt-1">
        {item.tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {item.tags.slice(0, 6).map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => onSelectTag?.(tag)}
                className="rounded-full border border-border bg-background-subtle px-2 py-0.5 text-[11px] text-foreground hover:border-primary hover:text-primary transition-colors cursor-pointer"
              >
                {tag}
              </button>
            ))}
          </div>
        )}

        <p className="text-sm leading-relaxed text-foreground/90 line-clamp-3">
          {isArxiv ? <MathText text={item.summary} /> : item.summary}
        </p>

        {passages && passages.length > 0 && (
          <div className="space-y-1.5 rounded-lg border border-border bg-background-subtle/70 p-2.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Matched Passages
            </p>
            <ul className="space-y-1.5">
              {passages.map((passage, idx) => (
                <li
                  key={`${passage.canonicalId}-${passage.pageNum}-${passage.ordinal}-${idx}`}
                  className="flex items-start gap-2 text-xs text-foreground/90"
                >
                  <button
                    type="button"
                    onClick={() => onInspectPassage?.(item, passage)}
                    className="shrink-0 rounded border border-primary/40 bg-primary-soft px-1.5 py-0.5 font-mono text-[11px] font-semibold text-primary hover:opacity-90 cursor-pointer"
                    aria-label={`Jump to section ${passage.pageNum} of ${item.title}`}
                  >
                    {item.format === 'pdf' ? `Page ${passage.pageNum}` : `Sec ${passage.pageNum}`}
                  </button>
                  <button
                    type="button"
                    onClick={() => onInspectPassage?.(item, passage)}
                    className="text-left leading-snug hover:text-primary transition-colors cursor-pointer line-clamp-2"
                  >
                    {renderHighlightedText(
                      passage.snippet,
                      passage.matchedTerms,
                      `lib-p-${idx}`,
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>

      <CardFooter className="border-t border-border bg-background-subtle/40 px-4 py-2.5">
        <Button size="sm" onClick={() => onOpen(item)}>
          <IconBook2 className="size-3.5" aria-hidden="true" />
          <span>{item.downloaded ? 'Read' : 'Inspect / Download'}</span>
        </Button>

        {onFindSimilar && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => onFindSimilar(item)}
            aria-label={`Find items similar to ${item.title}`}
          >
            <IconSparkles className="size-3.5" aria-hidden="true" />
            <span>Find Similar</span>
          </Button>
        )}

        {item.externalUrl && (
          <Button asChild size="sm" variant="outline">
            <a href={item.externalUrl} target="_blank" rel="noopener noreferrer">
              <span>Source</span>
              <IconExternalLink className="size-3" aria-hidden="true" />
            </a>
          </Button>
        )}
      </CardFooter>
    </Card>
  );
}
