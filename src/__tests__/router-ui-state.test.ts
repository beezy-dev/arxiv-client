import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_ROUTE,
  buildRoute,
  parseOpenRef,
  parseRoute,
  routeHistoryKey,
} from '@/lib/router';
import {
  CONTEXT_WIDTH_DEFAULT,
  CONTEXT_WIDTH_MAX,
  CONTEXT_WIDTH_MIN,
  clampContextWidth,
  loadUiState,
  saveUiState,
} from '@/lib/ui-state';

describe('router', () => {
  it('parses library routes with query, category and open reader', () => {
    const r = parseRoute(
      '/library/arxiv',
      '?q=attention&category=cs.LG&open=arxiv%3Ahep-th%2F9901001',
    );
    expect(r.section).toBe('catalogue');
    expect(r.catalogue).toBe('arxiv');
    expect(r.q).toBe('attention');
    expect(r.category).toBe('cs.LG');
    expect(r.open).toEqual({ catalogueId: 'arxiv', itemId: 'hep-th/9901001' });
  });

  it('parses settings tabs, maps legacy arxiv-bulk to arxiv, and falls back on unknown paths', () => {
    expect(parseRoute('/settings/embeddings', '').settingsTab).toBe('embeddings');
    expect(parseRoute('/settings/arxiv-bulk', '').settingsTab).toBe('arxiv');
    expect(parseRoute('/settings/bogus', '').settingsTab).toBe('arxiv');
    expect(parseRoute('/map', '').section).toBe('map');
    expect(parseRoute('/compare', '').section).toBe('compare');
    expect(parseRoute('/nope/whatever', '')).toEqual(DEFAULT_ROUTE);
    expect(parseRoute('/library/unknown', '').catalogue).toBe('arxiv');
  });

  it('round-trips state through buildRoute/parseRoute', () => {
    const state = {
      section: 'catalogue' as const,
      catalogue: 'gutenberg' as const,
      settingsTab: 'arxiv' as const,
      q: 'moby dick',
      category: '',
      open: { catalogueId: 'gutenberg', itemId: '2701' },
    };
    const url = buildRoute(state);
    expect(url).toBe('/library/gutenberg?q=moby+dick&open=gutenberg%3A2701');
    const [path, search] = url.split('?');
    expect(parseRoute(path, `?${search}`)).toEqual(state);
  });

  it('keeps open reader on non-library sections and drops q there', () => {
    const url = buildRoute({
      ...DEFAULT_ROUTE,
      section: 'map',
      q: 'ignored',
      open: { catalogueId: 'arxiv', itemId: '2401.00001' },
    });
    expect(url).toBe('/map?open=arxiv%3A2401.00001');
    expect(parseRoute('/map', '?open=arxiv%3A2401.00001').open).toEqual({
      catalogueId: 'arxiv',
      itemId: '2401.00001',
    });
  });

  it('only includes category for the arXiv catalogue', () => {
    expect(buildRoute({ ...DEFAULT_ROUTE, category: 'cs.LG' })).toBe(
      '/library/arxiv?category=cs.LG',
    );
    expect(
      buildRoute({ ...DEFAULT_ROUTE, catalogue: 'personal', category: 'cs.LG' }),
    ).toBe('/library/personal');
  });

  it('history key ignores search text so typing replaces instead of pushing', () => {
    expect(routeHistoryKey({ ...DEFAULT_ROUTE, q: 'a' })).toBe(
      routeHistoryKey({ ...DEFAULT_ROUTE, q: 'abc' }),
    );
    expect(routeHistoryKey({ ...DEFAULT_ROUTE, catalogue: 'all' })).not.toBe(
      routeHistoryKey(DEFAULT_ROUTE),
    );
  });

  it('rejects malformed open refs', () => {
    expect(parseOpenRef(null)).toBeNull();
    expect(parseOpenRef('nocolon')).toBeNull();
    expect(parseOpenRef(':x')).toBeNull();
    expect(parseOpenRef('arxiv:')).toBeNull();
  });
});

describe('ui-state persistence', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('returns defaults when nothing is stored or data is corrupt', () => {
    expect(loadUiState()).toEqual({
      contextOpen: false,
      contextTab: 'context',
      contextWidth: CONTEXT_WIDTH_DEFAULT,
      sidebarCollapsed: false,
    });
    localStorage.setItem('talamasca-ui-v1', '{not json');
    expect(loadUiState().contextOpen).toBe(false);
  });

  it('round-trips and clamps stored width', () => {
    saveUiState({
      contextOpen: true,
      contextTab: 'help',
      contextWidth: 480,
      sidebarCollapsed: true,
    });
    expect(loadUiState()).toEqual({
      contextOpen: true,
      contextTab: 'help',
      contextWidth: 480,
      sidebarCollapsed: true,
    });
    localStorage.setItem(
      'talamasca-ui-v1',
      JSON.stringify({ contextOpen: true, contextTab: 'search', contextWidth: 99999 }),
    );
    const loaded = loadUiState();
    expect(loaded.contextWidth).toBe(CONTEXT_WIDTH_MAX);
    expect(loaded.contextTab).toBe('context');
    expect(clampContextWidth(10)).toBe(CONTEXT_WIDTH_MIN);
    expect(clampContextWidth(Number.NaN)).toBe(CONTEXT_WIDTH_DEFAULT);
  });
});
