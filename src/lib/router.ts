import type { ActiveCatalogue } from '@/components/CatalogueRail';
import type { AppSection } from '@/components/Sidebar';
import type { SettingsTab } from '@/components/SourcesPanel';

export interface OpenRef {
  catalogueId: string;
  itemId: string;
}

export interface RouteState {
  section: AppSection;
  catalogue: ActiveCatalogue;
  settingsTab: SettingsTab;
  q: string;
  category: string;
  open: OpenRef | null;
}

const CATALOGUES: ActiveCatalogue[] = ['all', 'arxiv', 'gutenberg', 'personal'];
const SETTINGS_TABS: SettingsTab[] = [
  'arxiv',
  'gutenberg',
  'personal',
  'embeddings',
];

export const DEFAULT_ROUTE: RouteState = {
  section: 'catalogue',
  catalogue: 'arxiv',
  settingsTab: 'arxiv',
  q: '',
  category: '',
  open: null,
};

export function parseOpenRef(value: string | null): OpenRef | null {
  if (!value) return null;
  const idx = value.indexOf(':');
  if (idx <= 0 || idx === value.length - 1) return null;
  return { catalogueId: value.slice(0, idx), itemId: value.slice(idx + 1) };
}

/** Parse a location (pathname + search) into app route state. Unknown paths fall back to the Library. */
export function parseRoute(pathname: string, search: string): RouteState {
  const segments = pathname.split('/').filter(Boolean);
  const params = new URLSearchParams(search);
  const state: RouteState = { ...DEFAULT_ROUTE };

  const head = segments[0];
  state.open = parseOpenRef(params.get('open'));
  if (head === 'map') {
    state.section = 'map';
  } else if (head === 'compare') {
    state.section = 'compare';
  } else if (head === 'settings') {
    state.section = 'settings';
    const rawTab = segments[1];
    const mappedTab = (rawTab === 'arxiv-bulk' ? 'arxiv' : rawTab) as
      | SettingsTab
      | undefined;
    if (mappedTab && SETTINGS_TABS.includes(mappedTab)) state.settingsTab = mappedTab;
  } else {
    state.section = 'catalogue';
    const cat = segments[1] as ActiveCatalogue | undefined;
    if (head === 'library' && cat && CATALOGUES.includes(cat)) {
      state.catalogue = cat;
    }
    state.q = params.get('q') ?? '';
    state.category = params.get('category') ?? '';
  }
  return state;
}

/** Serialize route state into a canonical `pathname?search` string. */
export function buildRoute(state: RouteState): string {
  const openParam = state.open
    ? `open=${encodeURIComponent(`${state.open.catalogueId}:${state.open.itemId}`)}`
    : '';
  const withOpen = (base: string) => (openParam ? `${base}?${openParam}` : base);
  if (state.section === 'map') return withOpen('/map');
  if (state.section === 'compare') return withOpen('/compare');
  if (state.section === 'settings') return withOpen(`/settings/${state.settingsTab}`);

  const params = new URLSearchParams();
  if (state.q.trim()) params.set('q', state.q);
  if (state.category && state.catalogue === 'arxiv') {
    params.set('category', state.category);
  }
  if (state.open) {
    params.set('open', `${state.open.catalogueId}:${state.open.itemId}`);
  }
  const qs = params.toString();
  return `/library/${state.catalogue}${qs ? `?${qs}` : ''}`;
}

/** Structural key: changes that should create a new history entry (everything but the search text). */
export function routeHistoryKey(state: RouteState): string {
  return buildRoute({ ...state, q: '' });
}
