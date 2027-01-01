import { useMemo, useState } from 'react';
import {
  IconAdjustmentsHorizontal,
  IconLayoutGrid,
  IconList,
  IconSearch,
  IconX,
} from '@tabler/icons-react';
import type {
  PaperSearchField,
  PaperSortOrder,
  SearchMode,
} from '../../server/types.ts';
import {
  parseSearchQuery,
  removeQualifierToken,
} from '../../server/query-parser.ts';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';

export type ViewMode = 'cards' | 'table';

export interface FilterBarProps {
  searchText: string;
  onSearchTextChange: (value: string) => void;
  field: PaperSearchField;
  onFieldChange: (field: PaperSearchField) => void;
  yearMonth: string;
  onYearMonthChange: (value: string) => void;
  hasDoi: boolean;
  onHasDoiChange: (value: boolean) => void;
  hasJournal: boolean;
  onHasJournalChange: (value: boolean) => void;
  downloadedOnly: boolean;
  onDownloadedOnlyChange: (value: boolean) => void;
  sort: PaperSortOrder;
  onSortChange: (sort: PaperSortOrder) => void;
  searchMode?: SearchMode;
  onSearchModeChange?: (mode: SearchMode) => void;
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
  activeCategory: string;
  onClearCategory: () => void;
  onClearAll: () => void;
  hasAnyFilter: boolean;
  isIndexed: boolean;
}

export function FilterBar({
  searchText,
  onSearchTextChange,
  field,
  onFieldChange,
  yearMonth,
  onYearMonthChange,
  hasDoi,
  onHasDoiChange,
  hasJournal,
  onHasJournalChange,
  downloadedOnly,
  onDownloadedOnlyChange,
  sort,
  onSortChange,
  searchMode = 'keyword',
  onSearchModeChange,
  viewMode,
  onViewModeChange,
  activeCategory,
  onClearCategory,
  onClearAll,
  hasAnyFilter,
  isIndexed,
}: FilterBarProps) {
  const [filtersOpen, setFiltersOpen] = useState(false);
  const parsed = useMemo(() => parseSearchQuery(searchText), [searchText]);

  const secondaryFilterCount =
    (field !== 'all' ? 1 : 0) +
    (yearMonth.trim() ? 1 : 0) +
    (hasDoi ? 1 : 0) +
    (hasJournal ? 1 : 0);

  const hasActiveChips =
    parsed.tokens.length > 0 ||
    Boolean(activeCategory) ||
    secondaryFilterCount > 0;

  return (
    <section
      aria-label="Catalogue search and filters"
      className="rounded-md border border-border bg-surface p-3 space-y-2.5"
    >
      {/* Primary single-row toolbar */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[220px]">
          <label htmlFor="paper-search" className="visually-hidden">
            Search papers
          </label>
          <IconSearch
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            id="paper-search"
            type="search"
            value={searchText}
            onChange={(e) => onSearchTextChange(e.target.value)}
            placeholder="Search titles, authors, abstracts, or IDs (press / to focus)…"
            className="pl-9 pr-9"
          />
          {searchText && (
            <button
              type="button"
              onClick={() => onSearchTextChange('')}
              aria-label="Clear search query"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground cursor-pointer"
            >
              <IconX className="size-4" aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 px-1">
          <Checkbox
            id="filter-downloaded"
            checked={downloadedOnly}
            onCheckedChange={(checked) => onDownloadedOnlyChange(checked === true)}
          />
          <label
            htmlFor="filter-downloaded"
            className="text-xs font-medium text-foreground cursor-pointer select-none whitespace-nowrap"
          >
            Downloaded
          </label>
        </div>

        <Button
          size="sm"
          variant={filtersOpen || secondaryFilterCount > 0 ? 'soft' : 'secondary'}
          aria-expanded={filtersOpen}
          aria-controls="secondary-filters-panel"
          onClick={() => setFiltersOpen((v) => !v)}
        >
          <IconAdjustmentsHorizontal className="size-3.5" aria-hidden="true" />
          <span>Filters</span>
          {secondaryFilterCount > 0 && (
            <span className="rounded-sm bg-primary px-1.5 py-0 font-mono text-[10px] font-semibold text-primary-foreground">
              {secondaryFilterCount}
            </span>
          )}
        </Button>

        {onSearchModeChange && (
          <div
            role="group"
            aria-label="Search mode"
            className="inline-flex items-center rounded-md border border-border bg-background-subtle p-0.5"
          >
            {(['keyword', 'hybrid', 'semantic'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => onSearchModeChange(m)}
                aria-pressed={searchMode === m}
                className={cn(
                  'rounded px-2 py-1 text-xs font-medium capitalize cursor-pointer min-h-7',
                  searchMode === m
                    ? 'bg-primary-soft text-primary font-semibold'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {m}
              </button>
            ))}
          </div>
        )}

        <div
          role="group"
          aria-label="Result view mode"
          className="inline-flex items-center rounded-md border border-border bg-background-subtle p-0.5"
        >
          <button
            type="button"
            onClick={() => onViewModeChange('cards')}
            aria-pressed={viewMode === 'cards'}
            aria-label="Card view"
            className={cn(
              'inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium cursor-pointer min-h-7',
              viewMode === 'cards'
                ? 'bg-surface text-foreground'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <IconLayoutGrid className="size-3.5" aria-hidden="true" />
            <span>Cards</span>
          </button>
          <button
            type="button"
            onClick={() => onViewModeChange('table')}
            aria-pressed={viewMode === 'table'}
            aria-label="Table view"
            className={cn(
              'inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium cursor-pointer min-h-7',
              viewMode === 'table'
                ? 'bg-surface text-foreground'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <IconList className="size-3.5" aria-hidden="true" />
            <span>Table</span>
          </button>
        </div>
      </div>

      {/* Collapsible secondary filters popover/drawer */}
      {filtersOpen && (
        <div
          id="secondary-filters-panel"
          className="rounded-md border border-border bg-background-subtle p-3 space-y-3"
        >
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <label
                htmlFor="search-field"
                className="text-xs font-medium text-muted-foreground whitespace-nowrap"
              >
                Field
              </label>
              <select
                id="search-field"
                value={field}
                onChange={(e) => onFieldChange(e.target.value as PaperSearchField)}
                className="h-8 rounded-md border border-border-strong bg-surface px-2 text-xs text-foreground cursor-pointer"
              >
                <option value="all">All fields</option>
                <option value="title">Title</option>
                <option value="authors">Authors</option>
                <option value="abstract">Abstract</option>
                <option value="id">arXiv ID</option>
              </select>
            </div>

            <div className="flex items-center gap-2">
              <label
                htmlFor="sort-order"
                className="text-xs font-medium text-muted-foreground whitespace-nowrap"
              >
                Sort
              </label>
              <select
                id="sort-order"
                value={sort}
                onChange={(e) => onSortChange(e.target.value as PaperSortOrder)}
                disabled={!isIndexed}
                className="h-8 rounded-md border border-border-strong bg-surface px-2 text-xs text-foreground cursor-pointer disabled:opacity-50"
              >
                <option value="newest">Latest published</option>
                <option value="oldest">Oldest published</option>
                <option value="relevance">Relevance</option>
                <option value="id_asc">ID (A → Z)</option>
                <option value="id_desc">ID (Z → A)</option>
              </select>
            </div>

            <div className="flex items-center gap-2">
              <label
                htmlFor="year-month-filter"
                className="text-xs font-medium text-muted-foreground whitespace-nowrap"
              >
                Month
              </label>
              <Input
                id="year-month-filter"
                type="text"
                value={yearMonth}
                onChange={(e) => onYearMonthChange(e.target.value)}
                placeholder="2020-03 or 2003"
                className="h-8 w-36 text-xs font-mono"
              />
            </div>

            <div className="flex items-center gap-2">
              <Checkbox
                id="filter-has-doi"
                checked={hasDoi}
                onCheckedChange={(checked) => onHasDoiChange(checked === true)}
              />
              <label
                htmlFor="filter-has-doi"
                className="text-xs font-medium text-foreground cursor-pointer select-none"
              >
                Has DOI
              </label>
            </div>

            <div className="flex items-center gap-2">
              <Checkbox
                id="filter-has-journal"
                checked={hasJournal}
                onCheckedChange={(checked) => onHasJournalChange(checked === true)}
              />
              <label
                htmlFor="filter-has-journal"
                className="text-xs font-medium text-foreground cursor-pointer select-none"
              >
                Published in Journal
              </label>
            </div>
          </div>

          <p className="text-[11px] text-muted-foreground">
            Qualifiers:{' '}
            <code className="font-mono">cat:cs.LG</code>{' '}
            <code className="font-mono">-cat:hep-ph</code>{' '}
            <code className="font-mono">author:Name</code>{' '}
            <code className="font-mono">after:2025-01</code>{' '}
            <code className="font-mono">is:downloaded</code>
          </p>
        </div>
      )}

      {/* Active filter chips */}
      {hasActiveChips && (
        <div
          aria-label="Active search qualifiers"
          className="flex flex-wrap items-center gap-1.5"
        >
          {parsed.tokens.map((tok, idx) => (
            <button
              key={`${tok.start}-${tok.raw}-${idx}`}
              type="button"
              onClick={() =>
                onSearchTextChange(removeQualifierToken(searchText, tok))
              }
              aria-label={`Remove qualifier ${tok.raw}`}
              className={cn(
                'inline-flex items-center gap-1 rounded-sm border px-2 py-0.5 font-mono text-[11px] font-medium transition-colors cursor-pointer',
                tok.negated
                  ? 'border-destructive/40 bg-destructive-soft text-destructive hover:opacity-85'
                  : 'border-primary/30 bg-primary-soft text-primary hover:opacity-85',
              )}
            >
              <span>{tok.raw}</span>
              <IconX className="size-3" aria-hidden="true" />
            </button>
          ))}

          {activeCategory && (
            <button
              type="button"
              onClick={onClearCategory}
              aria-label={`Remove category filter ${activeCategory}`}
              className="inline-flex items-center gap-1 rounded-sm border border-primary/30 bg-primary-soft px-2 py-0.5 font-mono text-[11px] font-medium text-primary hover:opacity-85 cursor-pointer"
            >
              <span>{activeCategory}</span>
              <IconX className="size-3" aria-hidden="true" />
            </button>
          )}

          {field !== 'all' && (
            <button
              type="button"
              onClick={() => onFieldChange('all')}
              aria-label={`Remove field filter ${field}`}
              className="inline-flex items-center gap-1 rounded-sm border border-border bg-background-subtle px-2 py-0.5 text-[11px] font-medium text-foreground hover:border-primary cursor-pointer"
            >
              <span>Field: {field}</span>
              <IconX className="size-3" aria-hidden="true" />
            </button>
          )}

          {yearMonth.trim() && (
            <button
              type="button"
              onClick={() => onYearMonthChange('')}
              aria-label={`Remove month filter ${yearMonth}`}
              className="inline-flex items-center gap-1 rounded-sm border border-border bg-background-subtle px-2 py-0.5 font-mono text-[11px] font-medium text-foreground hover:border-primary cursor-pointer"
            >
              <span>Month: {yearMonth}</span>
              <IconX className="size-3" aria-hidden="true" />
            </button>
          )}

          {hasDoi && (
            <button
              type="button"
              onClick={() => onHasDoiChange(false)}
              aria-label="Remove Has DOI filter"
              className="inline-flex items-center gap-1 rounded-sm border border-border bg-background-subtle px-2 py-0.5 text-[11px] font-medium text-foreground hover:border-primary cursor-pointer"
            >
              <span>Has DOI</span>
              <IconX className="size-3" aria-hidden="true" />
            </button>
          )}

          {hasJournal && (
            <button
              type="button"
              onClick={() => onHasJournalChange(false)}
              aria-label="Remove Published in Journal filter"
              className="inline-flex items-center gap-1 rounded-sm border border-border bg-background-subtle px-2 py-0.5 text-[11px] font-medium text-foreground hover:border-primary cursor-pointer"
            >
              <span>Journal</span>
              <IconX className="size-3" aria-hidden="true" />
            </button>
          )}

          {hasAnyFilter && (
            <Button variant="ghost" size="sm" onClick={onClearAll}>
              Clear filters
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
