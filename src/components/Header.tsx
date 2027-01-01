import {
  IconBook2,
  IconChartDots,
  IconCloudDownload,
  IconColumns,
  IconDatabase,
  IconDeviceDesktop,
  IconMoon,
  IconRefresh,
  IconSun,
} from '@tabler/icons-react';
import type { IndexStatus } from '../../server/types.ts';
import type { ThemePreference } from '@/lib/theme';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export type AppSection = 'catalogue' | 'map' | 'compare' | 'bulk';

export interface HeaderProps {
  activeSection: AppSection;
  onSelectSection: (section: AppSection) => void;
  selectedCount: number;
  status: IndexStatus | null;
  theme: ThemePreference;
  systemScheme: 'light' | 'dark';
  onChangeTheme: (next: ThemePreference) => void;
  onRebuildIndex: () => void;
}

export function Header({
  activeSection,
  onSelectSection,
  selectedCount,
  status,
  theme,
  systemScheme,
  onChangeTheme,
  onRebuildIndex,
}: HeaderProps) {
  const formatCount = (n: number) => n.toLocaleString('en-US');

  return (
    <header className="sticky top-0 z-30 border-b border-border bg-surface/95 backdrop-blur-sm">
      <a
        href="#main-content"
        className="visually-hidden fixed left-3 top-3 z-50 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground shadow-md"
      >
        Skip to catalogue
      </a>

      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground font-serif font-bold text-lg shadow-xs">
            <span aria-hidden="true">T</span>
          </div>
          <div className="min-w-0">
            <p className="font-semibold tracking-tight text-foreground leading-tight truncate">
              Talamasca Library
            </p>
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {status?.mode === 'indexed' && (
                <Badge variant="success" className="py-0">
                  <IconDatabase className="size-3" aria-hidden="true" />
                  <span>{formatCount(status.indexedCount)} indexed</span>
                </Badge>
              )}
              {status?.mode === 'indexing' && (
                <Badge variant="info" className="py-0">
                  <IconRefresh
                    className="size-3 animate-spin"
                    aria-hidden="true"
                  />
                  <span>
                    Indexing {status.progressPercent}% (
                    {formatCount(status.indexedCount)})
                  </span>
                </Badge>
              )}
              {status?.mode === 'streaming' && (
                <Badge variant="warning" className="py-0">
                  <IconDatabase className="size-3" aria-hidden="true" />
                  <span>Streaming snapshot</span>
                </Badge>
              )}
              {status?.error && (
                <Badge variant="destructive" className="py-0">
                  {status.error}
                </Badge>
              )}
              {status && status.mode !== 'indexing' && (
                <button
                  type="button"
                  onClick={onRebuildIndex}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground hover:bg-surface-hover cursor-pointer"
                  aria-label="Rebuild local SQLite search index"
                >
                  <IconRefresh className="size-3" aria-hidden="true" />
                  <span>Re-index</span>
                </button>
              )}
            </div>
          </div>
        </div>

        <nav aria-label="Primary" className="flex items-center gap-1 rounded-lg border border-border bg-background-subtle p-1">
          <button
            type="button"
            onClick={() => onSelectSection('catalogue')}
            aria-current={activeSection === 'catalogue' ? 'page' : undefined}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors cursor-pointer min-h-8',
              activeSection === 'catalogue'
                ? 'bg-surface text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <IconBook2 className="size-4" aria-hidden="true" />
            <span>Library</span>
          </button>
          <button
            type="button"
            onClick={() => onSelectSection('map')}
            aria-current={activeSection === 'map' ? 'page' : undefined}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors cursor-pointer min-h-8',
              activeSection === 'map'
                ? 'bg-surface text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <IconChartDots className="size-4" aria-hidden="true" />
            <span>Semantic Map</span>
          </button>
          <button
            type="button"
            onClick={() => onSelectSection('compare')}
            aria-current={activeSection === 'compare' ? 'page' : undefined}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors cursor-pointer min-h-8',
              activeSection === 'compare'
                ? 'bg-surface text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <IconColumns className="size-4" aria-hidden="true" />
            <span>Compare</span>
          </button>
          <button
            type="button"
            onClick={() => onSelectSection('bulk')}
            aria-current={activeSection === 'bulk' ? 'page' : undefined}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors cursor-pointer min-h-8',
              activeSection === 'bulk'
                ? 'bg-surface text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <IconCloudDownload className="size-4" aria-hidden="true" />
            <span>Sources &amp; Bulk</span>
            {selectedCount > 0 && (
              <span className="ml-0.5 inline-flex min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-semibold text-primary-foreground">
                {selectedCount}
              </span>
            )}
          </button>
        </nav>

        <fieldset
          aria-label="Color theme"
          className="inline-flex items-center gap-0.5 rounded-lg border border-border bg-background-subtle p-0.5"
        >
          <legend className="visually-hidden">Color theme</legend>
          <Button
            variant={theme === 'system' ? 'secondary' : 'ghost'}
            size="sm"
            aria-pressed={theme === 'system'}
            aria-label={`System theme (currently ${systemScheme})`}
            onClick={() => onChangeTheme('system')}
            className="h-7 px-2"
          >
            <IconDeviceDesktop className="size-3.5" aria-hidden="true" />
            <span className="hidden md:inline">System</span>
          </Button>
          <Button
            variant={theme === 'light' ? 'secondary' : 'ghost'}
            size="sm"
            aria-pressed={theme === 'light'}
            aria-label="Light theme"
            onClick={() => onChangeTheme('light')}
            className="h-7 px-2"
          >
            <IconSun className="size-3.5" aria-hidden="true" />
            <span className="hidden md:inline">Light</span>
          </Button>
          <Button
            variant={theme === 'dark' ? 'secondary' : 'ghost'}
            size="sm"
            aria-pressed={theme === 'dark'}
            aria-label="Dark theme"
            onClick={() => onChangeTheme('dark')}
            className="h-7 px-2"
          >
            <IconMoon className="size-3.5" aria-hidden="true" />
            <span className="hidden md:inline">Dark</span>
          </Button>
        </fieldset>
      </div>
    </header>
  );
}
