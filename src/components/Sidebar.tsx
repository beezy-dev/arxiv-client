import {
  IconBook,
  IconBook2,
  IconBooks,
  IconChartDots,
  IconColumns,
  IconCommand,
  IconDatabase,
  IconDeviceDesktop,
  IconFlask,
  IconFolder,
  IconHelpCircle,
  IconLayoutSidebarLeftCollapse,
  IconLayoutSidebarLeftExpand,
  IconMoon,
  IconRefresh,
  IconSettings,
  IconSun,
  IconX,
} from '@tabler/icons-react';
import type { CatalogueSummary, IndexStatus } from '../../server/types.ts';
import type { ActiveCatalogue } from '@/components/CatalogueRail';
import type { ThemePreference } from '@/lib/theme';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

export type AppSection = 'catalogue' | 'map' | 'compare' | 'settings';

export interface SidebarProps {
  activeSection: AppSection;
  onSelectSection: (section: AppSection) => void;
  catalogues?: CatalogueSummary[];
  activeCatalogue?: ActiveCatalogue;
  onSelectCatalogue?: (catalogue: ActiveCatalogue) => void;
  semanticReady?: boolean;
  status: IndexStatus | null;
  theme: ThemePreference;
  systemScheme: 'light' | 'dark';
  onChangeTheme: (next: ThemePreference) => void;
  onRebuildIndex: () => void;
  onOpenCommandPalette?: () => void;
  onOpenSettingsHelp: () => void;
  onSetupArxiv?: () => void;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
}

const NAV_ITEMS: Array<{
  id: AppSection;
  label: string;
  icon: typeof IconBook2;
  requiresSemantic?: boolean;
}> = [
  { id: 'catalogue', label: 'Library', icon: IconBook2 },
  { id: 'map', label: 'Semantic Map', icon: IconChartDots, requiresSemantic: true },
  { id: 'compare', label: 'Compare', icon: IconColumns, requiresSemantic: true },
  { id: 'settings', label: 'Settings', icon: IconSettings },
];

const CATALOGUE_ITEMS: Array<{
  id: ActiveCatalogue;
  label: string;
  icon: typeof IconBooks;
}> = [
  { id: 'all', label: 'All Catalogues', icon: IconBooks },
  { id: 'arxiv', label: 'arXiv', icon: IconFlask },
  { id: 'gutenberg', label: 'Project Gutenberg', icon: IconBook },
  { id: 'personal', label: 'Personal', icon: IconFolder },
];

const THEME_CYCLE: ThemePreference[] = ['system', 'light', 'dark'];

function SidebarContent({
  activeSection,
  onSelectSection,
  catalogues = [],
  activeCatalogue = 'arxiv',
  onSelectCatalogue,
  semanticReady,
  status,
  theme,
  systemScheme,
  onChangeTheme,
  onRebuildIndex,
  onOpenCommandPalette,
  onOpenSettingsHelp,
  onSetupArxiv,
  collapsed = false,
  onToggleCollapse,
  onCloseMobile,
}: SidebarProps) {
  const formatCount = (n: number) => n.toLocaleString('en-US');
  const byId = new Map(catalogues.map((c) => [c.id, c]));

  const countFor = (id: ActiveCatalogue): number | null => {
    if (id === 'all') {
      if (catalogues.length === 0) return null;
      return catalogues.reduce(
        (acc, c) => (acc !== null && c.itemCount !== null ? acc + c.itemCount : null),
        0 as number | null,
      );
    }
    return byId.get(id)?.itemCount ?? null;
  };

  // General Library Index count across all catalogues (falls back to arXiv status count)
  const totalIndexedAcrossCatalogues =
    catalogues.length > 0
      ? catalogues.reduce((sum, c) => sum + (c.itemCount ?? 0), 0)
      : (status?.indexedCount ?? 0);

  const isIndexingAny =
    status?.mode === 'indexing' || catalogues.some((c) => c.status === 'indexing');

  const nextTheme =
    THEME_CYCLE[(THEME_CYCLE.indexOf(theme) + 1) % THEME_CYCLE.length];

  const ThemeCycleIcon =
    theme === 'dark' ? IconMoon : theme === 'light' ? IconSun : IconDeviceDesktop;

  return (
    <div className="flex h-full flex-col bg-background-subtle text-foreground">
      {/* Brand header + desktop collapse toggle */}
      <div
        className={cn(
          'flex items-center border-b border-border py-3',
          collapsed ? 'flex-col gap-2 px-2' : 'justify-between gap-2 px-3.5',
        )}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            aria-hidden="true"
            className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary font-serif text-sm font-bold text-primary-foreground"
            title="Talamasca Library"
          >
            T
          </span>
          {!collapsed && (
            <div className="min-w-0">
              <p className="text-sm font-semibold tracking-tight text-foreground truncate leading-tight">
                Talamasca Library
              </p>
              <p className="font-mono text-[10px] text-muted-foreground leading-tight">
                local-first
              </p>
            </div>
          )}
        </div>

        {onToggleCollapse && !onCloseMobile && (
          <button
            type="button"
            onClick={onToggleCollapse}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!collapsed}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-surface text-muted-foreground hover:border-primary hover:text-foreground cursor-pointer"
          >
            {collapsed ? (
              <IconLayoutSidebarLeftExpand className="size-4" aria-hidden="true" />
            ) : (
              <IconLayoutSidebarLeftCollapse className="size-4" aria-hidden="true" />
            )}
          </button>
        )}

        {onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close navigation"
            className="inline-flex size-7 items-center justify-center rounded border border-border bg-surface text-muted-foreground hover:text-foreground lg:hidden cursor-pointer"
          >
            <IconX className="size-4" aria-hidden="true" />
          </button>
        )}
      </div>

      {/* Primary navigation + Library catalogues */}
      <div
        className={cn(
          'panel-scroll flex-1 py-3 space-y-4',
          collapsed ? 'px-1.5' : 'px-2.5',
        )}
      >
        {onOpenCommandPalette && (
          <button
            type="button"
            onClick={() => {
              onOpenCommandPalette();
              onCloseMobile?.();
            }}
            aria-label="Quick search"
            title="Quick search (Ctrl+K)"
            className={cn(
              'flex w-full items-center rounded-md border border-border bg-surface text-xs text-muted-foreground hover:border-primary/60 hover:text-foreground transition-colors cursor-pointer touch-target',
              collapsed ? 'justify-center p-2' : 'justify-between gap-2 px-2.5 py-1.5',
            )}
          >
            <span className="inline-flex items-center gap-2 truncate">
              <IconCommand className="size-4 shrink-0 text-primary" aria-hidden="true" />
              {!collapsed && <span>Quick search…</span>}
            </span>
            {!collapsed && (
              <kbd className="rounded-sm border border-border bg-background-subtle px-1 py-0.5 font-mono text-[10px]">
                ^K
              </kbd>
            )}
          </button>
        )}

        <nav aria-label="Primary" className="space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.id;
            const showSetup = item.requiresSemantic && semanticReady === false;
            return (
              <div key={item.id}>
                <button
                  type="button"
                  onClick={() => {
                    onSelectSection(item.id);
                    onCloseMobile?.();
                  }}
                  aria-current={active ? 'page' : undefined}
                  aria-label={collapsed ? item.label : undefined}
                  title={
                    collapsed
                      ? showSetup
                        ? `${item.label} (Setup required)`
                        : item.label
                      : undefined
                  }
                  className={cn(
                    'group relative flex w-full items-center rounded-md border border-transparent text-left text-sm font-medium transition-colors cursor-pointer touch-target',
                    collapsed ? 'justify-center p-2' : 'gap-2.5 px-2.5 py-2',
                    active
                      ? 'border-border bg-surface text-foreground before:absolute before:inset-y-1.5 before:left-0 before:w-[3px] before:rounded-r before:bg-primary'
                      : 'text-muted-foreground hover:bg-surface-hover hover:text-foreground',
                  )}
                >
                  <Icon
                    className={cn(
                      'size-4 shrink-0',
                      active
                        ? 'text-primary'
                        : 'text-muted-foreground group-hover:text-foreground',
                    )}
                    aria-hidden="true"
                  />
                  {!collapsed && (
                    <>
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      {showSetup && (
                        <span
                          className="rounded-sm border border-warning/40 bg-warning-soft px-1.5 py-0.5 font-mono text-[10px] font-medium text-warning"
                          title="Download an embedding model in Settings to enable"
                        >
                          Setup
                        </span>
                      )}
                    </>
                  )}
                </button>

                {/* Catalogue sub-items nested under Library */}
                {item.id === 'catalogue' && onSelectCatalogue && (
                  <div
                    role="group"
                    aria-label="Library catalogues"
                    className={cn(
                      'mt-1 space-y-0.5',
                      collapsed
                        ? 'flex flex-col items-center border-t border-b border-border/60 py-1.5'
                        : 'ml-3.5 border-l border-border pl-2.5',
                    )}
                  >
                    {CATALOGUE_ITEMS.map((cat) => {
                      const CatIcon = cat.icon;
                      const catActive =
                        activeSection === 'catalogue' && activeCatalogue === cat.id;
                      const count = countFor(cat.id);
                      return (
                        <button
                          key={cat.id}
                          type="button"
                          onClick={() => {
                            onSelectCatalogue(cat.id);
                            onSelectSection('catalogue');
                            onCloseMobile?.();
                          }}
                          aria-pressed={catActive}
                          aria-label={collapsed ? cat.label : undefined}
                          title={
                            collapsed
                              ? count !== null
                                ? `${cat.label} (${formatCount(count)})`
                                : cat.label
                              : undefined
                          }
                          className={cn(
                            'flex items-center rounded-md text-xs transition-colors cursor-pointer',
                            collapsed
                              ? 'size-8 justify-center'
                              : 'w-full justify-between gap-2 px-2 py-1.5 text-left',
                            catActive
                              ? 'bg-primary-soft font-semibold text-primary'
                              : 'text-muted-foreground hover:bg-surface-hover hover:text-foreground',
                          )}
                        >
                          <span className="inline-flex items-center gap-1.5 min-w-0">
                            <CatIcon className="size-3.5 shrink-0" aria-hidden="true" />
                            {!collapsed && <span className="truncate">{cat.label}</span>}
                          </span>
                          {!collapsed && count !== null && (
                            <span className="shrink-0 font-mono text-[11px] opacity-80">
                              {formatCount(count)}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </nav>

        {/* General Library Index Status Card */}
        {collapsed ? (
          <div className="flex flex-col items-center gap-1.5 border-t border-border pt-3">
            <button
              type="button"
              onClick={onRebuildIndex}
              disabled={isIndexingAny}
              aria-label={`Library index: ${formatCount(totalIndexedAcrossCatalogues)} indexed. Click to re-index.`}
              title={`Library Index: ${formatCount(totalIndexedAcrossCatalogues)} indexed`}
              className="inline-flex size-8 items-center justify-center rounded-md border border-border bg-surface text-success hover:border-primary cursor-pointer disabled:opacity-60"
            >
              {isIndexingAny ? (
                <IconRefresh className="size-4 animate-spin text-primary" aria-hidden="true" />
              ) : (
                <IconDatabase className="size-4" aria-hidden="true" />
              )}
            </button>
          </div>
        ) : (
          <div className="rounded-md border border-border bg-surface p-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Library Index
              </span>
              {status && !isIndexingAny && (
                <button
                  type="button"
                  onClick={onRebuildIndex}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-surface-hover hover:text-foreground cursor-pointer"
                  aria-label="Rebuild local SQLite search index"
                >
                  <IconRefresh className="size-3" aria-hidden="true" />
                  <span>Re-index</span>
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {isIndexingAny ? (
                <div className="w-full space-y-1.5">
                  <Badge variant="info" className="py-0 font-mono text-[11px]">
                    <IconRefresh className="size-3 animate-spin" aria-hidden="true" />
                    <span>
                      Indexing {status?.progressPercent ?? 0}% (
                      {formatCount(totalIndexedAcrossCatalogues)})
                    </span>
                  </Badge>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-background-subtle">
                    <div
                      className="h-full bg-primary transition-all duration-300"
                      style={{ width: `${status?.progressPercent ?? 0}%` }}
                    />
                  </div>
                </div>
              ) : totalIndexedAcrossCatalogues > 0 || status?.mode === 'indexed' ? (
                <Badge variant="success" className="py-0 font-mono text-[11px]">
                  <IconDatabase className="size-3" aria-hidden="true" />
                  <span>{formatCount(totalIndexedAcrossCatalogues)} indexed</span>
                </Badge>
              ) : status?.mode === 'streaming' ? (
                <Badge variant="warning" className="py-0 text-[11px]">
                  <IconDatabase className="size-3" aria-hidden="true" />
                  <span>Streaming snapshot</span>
                </Badge>
              ) : (
                <span className="text-xs text-muted-foreground">Connecting…</span>
              )}

              {status?.error && (
                <div className="w-full space-y-1.5">
                  <Badge variant="destructive" className="py-0 whitespace-normal text-[11px]">
                    {status.error}
                  </Badge>
                  {onSetupArxiv && (
                    <button
                      type="button"
                      onClick={() => {
                        onSetupArxiv();
                        onCloseMobile?.();
                      }}
                      className="text-xs font-medium text-primary hover:underline cursor-pointer"
                    >
                      Set up snapshot →
                    </button>
                  )}
                </div>
              )}
            </div>

            {catalogues.length > 0 && (
              <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-[11px] text-muted-foreground">
                {catalogues.map((cat) => (
                  <span key={cat.id} className="inline-flex items-center gap-1">
                    <span>{cat.id === 'gutenberg' ? 'Gutenberg' : cat.id === 'personal' ? 'Personal' : 'arXiv'}:</span>
                    <span className="font-mono text-foreground">
                      {cat.itemCount !== null ? formatCount(cat.itemCount) : '—'}
                    </span>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Footer: global Help + Color theme switcher */}
      <div
        className={cn(
          'border-t border-border p-2.5 space-y-2',
          collapsed && 'flex flex-col items-center px-1.5',
        )}
      >
        <button
          type="button"
          onClick={() => {
            onOpenSettingsHelp();
            onCloseMobile?.();
          }}
          aria-label={collapsed ? 'Help & shortcuts' : undefined}
          title={collapsed ? 'Help & shortcuts' : undefined}
          className={cn(
            'flex items-center rounded-md text-xs font-medium text-muted-foreground hover:bg-surface-hover hover:text-foreground cursor-pointer',
            collapsed ? 'size-8 justify-center' : 'w-full gap-2 px-2 py-1.5',
          )}
        >
          <IconHelpCircle className="size-4 shrink-0 text-primary" aria-hidden="true" />
          {!collapsed && <span>Help &amp; shortcuts</span>}
        </button>

        {collapsed ? (
          <button
            type="button"
            onClick={() => onChangeTheme(nextTheme)}
            aria-label={`Color theme: ${theme}. Switch to ${nextTheme}`}
            title={`Theme: ${theme} (click for ${nextTheme})`}
            className="inline-flex size-8 items-center justify-center rounded-md border border-border bg-surface text-foreground hover:border-primary cursor-pointer"
          >
            <ThemeCycleIcon className="size-4" aria-hidden="true" />
          </button>
        ) : (
          <fieldset
            aria-label="Color theme"
            className="grid grid-cols-3 gap-1 rounded-md border border-border bg-surface p-0.5"
          >
            <legend className="visually-hidden">Color theme</legend>
            <button
              type="button"
              aria-pressed={theme === 'system'}
              aria-label={`System theme (currently ${systemScheme})`}
              onClick={() => onChangeTheme('system')}
              className={cn(
                'inline-flex h-7 items-center justify-center gap-1 rounded-sm text-xs font-medium transition-colors cursor-pointer',
                theme === 'system'
                  ? 'bg-primary-soft text-primary border border-primary/40'
                  : 'text-muted-foreground hover:bg-surface-hover hover:text-foreground',
              )}
            >
              <IconDeviceDesktop className="size-3.5" aria-hidden="true" />
              <span>Sys</span>
            </button>
            <button
              type="button"
              aria-pressed={theme === 'light'}
              aria-label="Light theme"
              onClick={() => onChangeTheme('light')}
              className={cn(
                'inline-flex h-7 items-center justify-center gap-1 rounded-sm text-xs font-medium transition-colors cursor-pointer',
                theme === 'light'
                  ? 'bg-primary-soft text-primary border border-primary/40'
                  : 'text-muted-foreground hover:bg-surface-hover hover:text-foreground',
              )}
            >
              <IconSun className="size-3.5" aria-hidden="true" />
              <span>Light</span>
            </button>
            <button
              type="button"
              aria-pressed={theme === 'dark'}
              aria-label="Dark theme"
              onClick={() => onChangeTheme('dark')}
              className={cn(
                'inline-flex h-7 items-center justify-center gap-1 rounded-sm text-xs font-medium transition-colors cursor-pointer',
                theme === 'dark'
                  ? 'bg-primary-soft text-primary border border-primary/40'
                  : 'text-muted-foreground hover:bg-surface-hover hover:text-foreground',
              )}
            >
              <IconMoon className="size-3.5" aria-hidden="true" />
              <span>Dark</span>
            </button>
          </fieldset>
        )}
      </div>
    </div>
  );
}

export function Sidebar(props: SidebarProps) {
  return (
    <>
      <a
        href="#main-content"
        className="visually-hidden fixed left-3 top-3 z-50 rounded-md border-2 border-white bg-primary px-3 py-2 text-xs font-semibold text-white shadow-md"
      >
        Skip to main content
      </a>

      {/* Desktop persistent left panel */}
      <aside
        aria-label="Primary sidebar"
        className="hidden lg:flex lg:flex-col lg:border-r lg:border-border lg:min-h-0"
      >
        <SidebarContent {...props} onCloseMobile={undefined} />
      </aside>

      {/* Mobile slide-over drawer (always expanded) */}
      {props.mobileOpen && (
        <div
          className="fixed inset-0 z-50 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
        >
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-[2px]"
            aria-hidden="true"
            onClick={props.onCloseMobile}
          />
          <aside className="relative z-10 flex h-full w-[min(17.5rem,85dvw)] flex-col border-r border-border-strong shadow-2xl">
            <SidebarContent {...props} collapsed={false} onToggleCollapse={undefined} />
          </aside>
        </div>
      )}
    </>
  );
}
