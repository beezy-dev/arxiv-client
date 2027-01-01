import {
  IconBook,
  IconBooks,
  IconFlask,
  IconFolder,
} from '@tabler/icons-react';
import type { CatalogueSummary } from '../../server/types.ts';
import { cn } from '@/lib/utils';

export type ActiveCatalogue = 'all' | 'arxiv' | 'gutenberg' | 'personal';

export interface CatalogueRailProps {
  catalogues: CatalogueSummary[];
  activeCatalogue: ActiveCatalogue;
  onSelectCatalogue: (catalogue: ActiveCatalogue) => void;
}

const ICON_MAP = {
  all: IconBooks,
  arxiv: IconFlask,
  gutenberg: IconBook,
  personal: IconFolder,
} as const;

export function CatalogueRail({
  catalogues,
  activeCatalogue,
  onSelectCatalogue,
}: CatalogueRailProps) {
  const byId = new Map(catalogues.map((c) => [c.id, c]));

  const tabs: Array<{
    id: ActiveCatalogue;
    label: string;
    count: number | null;
  }> = [
    {
      id: 'all',
      label: 'All Catalogues',
      count: catalogues.reduce(
        (acc, c) => (acc !== null && c.itemCount !== null ? acc + c.itemCount : null),
        0 as number | null,
      ),
    },
    {
      id: 'arxiv',
      label: 'arXiv',
      count: byId.get('arxiv')?.itemCount ?? null,
    },
    {
      id: 'gutenberg',
      label: 'Project Gutenberg',
      count: byId.get('gutenberg')?.itemCount ?? 0,
    },
    {
      id: 'personal',
      label: 'Personal Library',
      count: byId.get('personal')?.itemCount ?? 0,
    },
  ];

  return (
    <nav
      aria-label="Library catalogues"
      className="mb-4 flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-surface p-1.5"
    >
      {tabs.map((tab) => {
        const Icon = ICON_MAP[tab.id];
        const active = activeCatalogue === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => onSelectCatalogue(tab.id)}
            aria-pressed={active}
            className={cn(
              'inline-flex items-center gap-2 rounded-sm border px-3 py-1.5 font-mono text-xs font-semibold transition-colors cursor-pointer min-h-8',
              active
                ? 'border-primary bg-primary-soft text-primary font-bold'
                : 'border-transparent text-muted-foreground hover:bg-surface-hover hover:text-foreground',
            )}
          >
            <Icon className="size-4 shrink-0" aria-hidden="true" />
            <span>{tab.label}</span>
            {tab.count !== null && (
              <span
                className={cn(
                  'rounded-full px-1.5 py-0.5 font-mono text-[11px]',
                  active
                    ? 'bg-surface text-primary'
                    : 'bg-background-subtle text-muted-foreground',
                )}
              >
                {tab.count.toLocaleString('en-US')}
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );
}
