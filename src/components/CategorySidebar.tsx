import { useState } from 'react';
import { IconChevronDown, IconChevronUp, IconTag } from '@tabler/icons-react';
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
      className="rounded-xl border border-border bg-surface p-3 shadow-xs lg:sticky lg:top-20 lg:self-start"
    >
      <div className="flex items-center justify-between gap-2 pb-2 lg:border-b lg:border-border">
        <div className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
          <IconTag className="size-4 text-primary" aria-hidden="true" />
          <h2>Categories</h2>
        </div>
        <button
          type="button"
          onClick={() => setExpandedMobile((v) => !v)}
          aria-expanded={expandedMobile}
          aria-controls="category-list-panel"
          className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-muted-foreground hover:text-foreground lg:hidden cursor-pointer"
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
          expandedMobile ? 'block' : 'hidden lg:block',
        )}
      >
        <button
          type="button"
          onClick={() => onSelectCategory('')}
          aria-pressed={!selectedCategory}
          className={cn(
            'flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs font-medium transition-colors cursor-pointer min-h-8',
            !selectedCategory
              ? 'bg-primary-soft text-primary font-semibold'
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
                'flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer min-h-8',
                active
                  ? 'bg-primary-soft text-primary font-semibold'
                  : 'text-foreground hover:bg-surface-hover',
              )}
              title={hasDistinctLabel ? `${label} (${cat.code})` : cat.code}
            >
              <span className="min-w-0 flex-1 flex flex-col">
                <span
                  className={cn(
                    'truncate',
                    active
                      ? 'font-semibold text-primary'
                      : 'font-medium text-foreground',
                  )}
                >
                  {label}
                </span>
                {hasDistinctLabel && (
                  <span className="truncate font-mono text-[10px] font-normal text-muted-foreground">
                    {cat.code}
                  </span>
                )}
              </span>
              {cat.count !== null && (
                <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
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
