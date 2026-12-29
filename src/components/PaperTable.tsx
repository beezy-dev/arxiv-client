import {
  IconBook2,
  IconExternalLink,
  IconFileTypePdf,
} from '@tabler/icons-react';
import type { ArxivPaper } from '../../server/types.ts';
import {
  cleanTextWhitespace,
  getArxivLinks,
  getPublishedDate,
  splitCategories,
} from '@/lib/arxiv';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { MathText } from '@/components/MathText';

export interface PaperTableProps {
  papers: ArxivPaper[];
  selectedIds: Set<string>;
  onToggleSelect: (paper: ArxivPaper) => void;
  onInspect: (paper: ArxivPaper, initialLayout?: 'split' | 'pdf') => void;
  onSelectCategory: (category: string) => void;
}

export function PaperTable({
  papers,
  selectedIds,
  onToggleSelect,
  onInspect,
  onSelectCategory,
}: PaperTableProps) {
  return (
    <div
      tabIndex={0}
      role="region"
      aria-labelledby="catalogue-table-caption"
      className="table-wrapper"
    >
      <table className="arxiv-table">
        <caption id="catalogue-table-caption" className="visually-hidden">
          arXiv metadata catalogue results
        </caption>
        <thead>
          <tr>
            <th scope="col" className="w-10">
              <span className="visually-hidden">Select</span>
            </th>
            <th scope="col">arXiv ID</th>
            <th scope="col">Title &amp; Authors</th>
            <th scope="col">Categories</th>
            <th scope="col">Published</th>
            <th scope="col">Actions</th>
          </tr>
        </thead>
        <tbody>
          {papers.map((paper) => {
            const links = getArxivLinks(paper);
            const categories = splitCategories(paper.categories);
            const isSelected = selectedIds.has(paper.id);
            return (
              <tr key={paper.id}>
                <td>
                  <Checkbox
                    checked={isSelected}
                    onCheckedChange={() => onToggleSelect(paper)}
                    aria-label={`Select ${paper.id} for bulk GCS download`}
                  />
                </td>
                <th scope="row">
                  <button
                    type="button"
                    onClick={() => onInspect(paper, 'split')}
                    className="font-mono text-xs font-semibold text-primary hover:underline cursor-pointer"
                  >
                    {paper.id}
                  </button>
                </th>
                <td className="min-w-[260px] max-w-[480px]">
                  <button
                    type="button"
                    onClick={() => onInspect(paper, 'split')}
                    className="text-left font-medium text-foreground hover:text-primary transition-colors cursor-pointer"
                  >
                    <MathText text={cleanTextWhitespace(paper.title)} />
                  </button>
                  <p className="mt-0.5 text-xs text-muted-foreground line-clamp-1">
                    {cleanTextWhitespace(paper.authors)}
                  </p>
                </td>
                <td>
                  <div className="flex flex-wrap gap-1 max-w-[200px]">
                    {categories.map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => onSelectCategory(cat)}
                        className="rounded border border-border bg-background-subtle px-1.5 py-0.5 font-mono text-[11px] hover:border-primary hover:text-primary cursor-pointer"
                      >
                        {cat}
                      </button>
                    ))}
                  </div>
                </td>
                <td className="whitespace-nowrap font-mono text-xs text-muted-foreground">
                  {getPublishedDate(paper) || '—'}
                </td>
                <td>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => onInspect(paper, 'split')}
                      aria-label={`Inspect ${paper.id}`}
                    >
                      <IconBook2 className="size-3.5" aria-hidden="true" />
                      <span>Details</span>
                    </Button>
                    <Button
                      size="sm"
                      variant="soft"
                      onClick={() => onInspect(paper, 'pdf')}
                      aria-label={`Read embedded PDF for ${paper.id}`}
                    >
                      <IconFileTypePdf className="size-3.5" aria-hidden="true" />
                      <span>Read</span>
                    </Button>
                    <Button asChild size="sm" variant="ghost">
                      <a
                        href={links.pdfUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Open external PDF for ${paper.id}`}
                      >
                        <span>PDF</span>
                        <IconExternalLink className="size-3" aria-hidden="true" />
                      </a>
                    </Button>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
