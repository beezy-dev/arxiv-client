import { useState } from 'react';
import { IconChevronDown, IconChevronUp } from '@tabler/icons-react';
import type { CategoryCount } from '../../server/types.ts';
import { getCategoryLabel } from '@/lib/arxiv';
import { cn } from '@/lib/utils';

export interface CategorySidebarProps {
  categories: CategoryCount[];
  selectedCategory: string;
  onSelectCategory: (code: string) => void;
}

export function CategorySidebar({
  categories,
  selectedCategory,
  onSelectCategory,
}: CategorySidebarProps) {
  const [expandedMobile, setExpandedMobile] = useState(false);

  return (
    <aside
      aria-label="Category filters"
      className="rounded-md border border-border bg-surface p-3 @4xl:sticky @4xl:top-4 @4xl:self-start"
    >
      <div className="flex items-center justify-between gap-2 pb-2 @4xl:border-b @4xl:border-border">
        <h2 className="text-sm font-normal text-foreground">Categories</h2>
        <button
          type="button"
          onClick={() => setExpandedMobile((v) => !v)}
          aria-expanded={expandedMobile}
          aria-controls="category-list-panel"
          className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-normal text-muted-foreground hover:text-foreground @4xl:hidden cursor-pointer"
        >
          <span>{expandedMobile ? 'Hide' : 'Show'}</span>
          {expandedMobile ? (
            <IconChevronUp className="size-3.5" aria-hidden="true" />
          ) : (
            <IconChevronDown className="size-3.5" aria-hidden="true" />
          )}
        </button>
      </div>

      <div
        id="category-list-panel"
        className={cn(
          'mt-2 space-y-1 max-h-[65vh] overflow-y-auto pr-1',
          expandedMobile ? 'block' : 'hidden @4xl:block',
        )}
      >
        <button
          type="button"
          onClick={() => onSelectCategory('')}
          aria-pressed={!selectedCategory}
          className={cn(
            'flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs font-normal transition-colors cursor-pointer min-h-8',
            !selectedCategory
              ? 'bg-primary-soft text-primary'
              : 'text-foreground hover:bg-surface-hover',
          )}
        >
          <span>All categories</span>
        </button>

        {categories.map((cat) => {
          const active = selectedCategory === cat.code;
          const label = getCategoryLabel(cat.code);
          const hasDistinctLabel = label !== cat.code;
          return (
            <button
              key={cat.code}
              type="button"
              onClick={() => onSelectCategory(active ? '' : cat.code)}
              aria-pressed={active}
              className={cn(
                'flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-normal transition-colors cursor-pointer min-h-8',
                active
                  ? 'bg-primary-soft text-primary'
                  : 'text-foreground hover:bg-surface-hover',
              )}
              title={hasDistinctLabel ? `${label} (${cat.code})` : cat.code}
            >
              <span
                className={cn(
                  'min-w-0 flex-1 truncate font-normal',
                  active ? 'text-primary' : 'text-foreground',
                )}
              >
                {label}
              </span>
              {cat.count !== null && (
                <span className="shrink-0 font-mono text-[11px] font-normal text-muted-foreground">
                  {cat.count.toLocaleString('en-US')}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </aside>
  );
}
