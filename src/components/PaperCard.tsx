import {
  IconBook2,
  IconExternalLink,
  IconFileTypePdf,
  IconQuote,
  IconSparkles,
} from '@tabler/icons-react';
import type { ArxivPaper, PassageMatch } from '../../server/types.ts';
import {
  cleanTextWhitespace,
  getArxivLinks,
  getPublishedDate,
  splitCategories,
} from '@/lib/arxiv';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { MathText } from '@/components/MathText';
import { renderHighlightedText } from '@/components/MarkdownView';

export interface PaperCardProps {
  paper: ArxivPaper;
  isSelected: boolean;
  passages?: PassageMatch[];
  onToggleSelect: (paper: ArxivPaper) => void;
  onInspect: (paper: ArxivPaper, initialLayout?: 'split' | 'pdf') => void;
  onInspectPassage?: (paper: ArxivPaper, passage: PassageMatch) => void;
  onFindSimilar?: (paper: ArxivPaper) => void;
  onSelectCategory: (category: string) => void;
}

export function PaperCard({
  paper,
  isSelected,
  passages,
  onToggleSelect,
  onInspect,
  onInspectPassage,
  onFindSimilar,
  onSelectCategory,
}: PaperCardProps) {
  const links = getArxivLinks(paper);
  const categories = splitCategories(paper.categories);
  const cleanTitle = cleanTextWhitespace(paper.title);
  const cleanAuthors = cleanTextWhitespace(paper.authors);
  const cleanAbstract = cleanTextWhitespace(paper.abstract);
  const versionCount = paper.versions?.length ?? 0;
  const publishedDate = getPublishedDate(paper);

  return (
    <Card className="flex flex-col transition-colors hover:border-border-strong">
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <Checkbox
              checked={isSelected}
              onCheckedChange={() => onToggleSelect(paper)}
              aria-label={`Select ${paper.id} for bulk GCS download`}
            />
            <button
              type="button"
              onClick={() => onInspect(paper, 'split')}
              className="font-mono text-xs font-semibold text-primary hover:underline cursor-pointer"
            >
              arXiv:{paper.id}
            </button>
            {versionCount > 0 && (
              <Badge variant="outline" className="font-mono text-[11px]">
                v{versionCount}
              </Badge>
            )}
            {publishedDate && (
              <span className="text-xs text-muted-foreground">
                Published {publishedDate}
              </span>
            )}
            {paper.update_date && paper.update_date !== publishedDate && (
              <span className="text-xs text-muted-foreground/80">
                (Updated {paper.update_date})
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {paper.doi && (
              <Badge variant="info" className="text-[11px]">
                DOI
              </Badge>
            )}
            {paper['journal-ref'] && (
              <Badge variant="success" className="text-[11px]">
                <IconQuote className="size-3" aria-hidden="true" />
                Journal
              </Badge>
            )}
          </div>
        </div>

        <h3 className="mt-1.5 font-serif text-base font-semibold leading-snug tracking-tight text-foreground">
          <button
            type="button"
            onClick={() => onInspect(paper, 'split')}
            className="text-left hover:text-primary transition-colors cursor-pointer"
          >
            <MathText text={cleanTitle} />
          </button>
        </h3>

        <p className="text-sm text-muted-foreground line-clamp-2">
          {cleanAuthors}
        </p>
      </CardHeader>

      <CardContent className="flex-1 space-y-3 pt-1">
        <div className="flex flex-wrap gap-1.5">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => onSelectCategory(cat)}
              className="rounded-full border border-border bg-background-subtle px-2 py-0.5 font-mono text-[11px] font-medium text-foreground hover:border-primary hover:text-primary transition-colors cursor-pointer"
              aria-label={`Filter by category ${cat}`}
            >
              {cat}
            </button>
          ))}
        </div>

        <p className="text-sm leading-relaxed text-foreground/90 line-clamp-3">
          <MathText text={cleanAbstract} />
        </p>

        {paper.comments && (
          <p className="text-xs text-muted-foreground line-clamp-1">
            {cleanTextWhitespace(paper.comments)}
          </p>
        )}

        {passages && passages.length > 0 && (
          <div className="space-y-1.5 rounded-lg border border-border bg-background-subtle/70 p-2.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Matched PDF Passages
            </p>
            <ul className="space-y-1.5">
              {passages.map((passage, idx) => (
                <li
                  key={`${passage.canonicalId}-${passage.pageNum}-${passage.ordinal}-${idx}`}
                  className="flex items-start gap-2 text-xs text-foreground/90"
                >
                  <button
                    type="button"
                    onClick={() => onInspectPassage?.(paper, passage)}
                    className="shrink-0 rounded border border-primary/40 bg-primary-soft px-1.5 py-0.5 font-mono text-[11px] font-semibold text-primary hover:opacity-90 cursor-pointer"
                    aria-label={`Jump to page ${passage.pageNum} of ${paper.id}`}
                  >
                    Page {passage.pageNum}
                  </button>
                  <button
                    type="button"
                    onClick={() => onInspectPassage?.(paper, passage)}
                    className="text-left leading-snug hover:text-primary transition-colors cursor-pointer line-clamp-2"
                  >
                    {renderHighlightedText(
                      passage.snippet,
                      passage.matchedTerms,
                      `card-p-${idx}`,
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>

      <CardFooter className="border-t border-border bg-background-subtle/40 px-4 py-2.5">
        <Button
          size="sm"
          onClick={() => onInspect(paper, 'split')}
          aria-label={`Read and inspect details for ${paper.id}`}
        >
          <IconBook2 className="size-3.5" aria-hidden="true" />
          <span>Inspect</span>
        </Button>

        <Button
          size="sm"
          variant="soft"
          onClick={() => onInspect(paper, 'pdf')}
          aria-label={`Open embedded PDF reader for ${paper.id}`}
        >
          <IconFileTypePdf className="size-3.5" aria-hidden="true" />
          <span>Read PDF</span>
        </Button>

        {onFindSimilar && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => onFindSimilar(paper)}
            aria-label={`Find items similar to ${paper.id}`}
          >
            <IconSparkles className="size-3.5" aria-hidden="true" />
            <span>Find Similar</span>
          </Button>
        )}

        <Button asChild size="sm" variant="outline">
          <a
            href={links.absUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Open arXiv abstract page for ${paper.id}`}
          >
            <span>Abstract</span>
            <IconExternalLink className="size-3" aria-hidden="true" />
          </a>
        </Button>

        <Button asChild size="sm" variant="outline">
          <a
            href={links.pdfUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Open arXiv PDF for ${paper.id}`}
          >
            <span>PDF</span>
            <IconExternalLink className="size-3" aria-hidden="true" />
          </a>
        </Button>

        {links.doiUrl && (
          <Button asChild size="sm" variant="ghost">
            <a
              href={links.doiUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Open DOI link for ${paper.id}`}
            >
              <span>DOI</span>
              <IconExternalLink className="size-3" aria-hidden="true" />
            </a>
          </Button>
        )}
      </CardFooter>
    </Card>
  );
}
