import type {
  ItemFormat,
  PaperQuery,
  PaperSortOrder,
  UnifiedLibraryQuery,
} from './types.ts';

export interface QualifierToken {
  raw: string;
  key: string;
  value: string;
  negated: boolean;
  start: number;
  end: number;
}

export interface ParsedQualifierFilters {
  categories: string[];
  excludeCategories: string[];
  sources: string[];
  excludeSources: string[];
  formats: ItemFormat[];
  language?: string;
  authors: string[];
  titles: string[];
  id?: string;
  yearMonth?: string;
  publishedAfter?: string;
  publishedBefore?: string;
  hasDoi?: boolean;
  hasJournal?: boolean;
  downloadedOnly?: boolean;
  sort?: PaperSortOrder;
}

export interface ParsedSearchQuery {
  freeText: string;
  tokens: QualifierToken[];
  filters: ParsedQualifierFilters;
}

const KNOWN_KEYS = new Map<string, string>([
  ['cat', 'cat'],
  ['category', 'cat'],
  ['source', 'source'],
  ['catalogue', 'source'],
  ['format', 'format'],
  ['lang', 'lang'],
  ['language', 'lang'],
  ['author', 'author'],
  ['title', 'title'],
  ['id', 'id'],
  ['month', 'month'],
  ['after', 'after'],
  ['before', 'before'],
  ['is', 'is'],
  ['sort', 'sort'],
]);

const VALID_FORMATS = new Set<ItemFormat>(['pdf', 'epub', 'txt', 'md', 'html']);

const VALID_SORTS = new Set<PaperSortOrder>([
  'relevance',
  'newest',
  'oldest',
  'id_asc',
  'id_desc',
]);

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function toIsoDate(d: Date): string {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export function normalizeDateBound(
  raw: string,
  bound: 'start' | 'end',
  now: Date = new Date(),
): string | null {
  const value = raw.trim().toLowerCase();
  if (!value) return null;

  const relMatch = /^(\d+)([dmy])$/.exec(value);
  if (relMatch) {
    const amount = Number(relMatch[1]);
    const unit = relMatch[2];
    const target = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    );
    if (unit === 'd') target.setUTCDate(target.getUTCDate() - amount);
    if (unit === 'm') target.setUTCMonth(target.getUTCMonth() - amount);
    if (unit === 'y') target.setUTCFullYear(target.getUTCFullYear() - amount);
    return toIsoDate(target);
  }

  const fullDate = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (fullDate) {
    return `${fullDate[1]}-${fullDate[2]}-${fullDate[3]}`;
  }

  const ym = /^(\d{4})-(\d{2})$/.exec(value);
  if (ym) {
    if (bound === 'start') {
      return `${ym[1]}-${ym[2]}-01`;
    }
    const year = Number(ym[1]);
    const month = Number(ym[2]);
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return `${ym[1]}-${ym[2]}-${pad2(lastDay)}`;
  }

  const yearOnly = /^(\d{4})$/.exec(value);
  if (yearOnly) {
    return bound === 'start' ? `${yearOnly[1]}-01-01` : `${yearOnly[1]}-12-31`;
  }

  return null;
}

function splitList(value: string): string[] {
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Parses qualifier tokens such as `cat:cs.LG,cs.AI`, `-cat:hep-ph`,
 * `author:"Pavel Nadolsky"`, `after:2025-01`, `before:30d`, `is:downloaded`,
 * and `sort:newest` out of a free-form search string.
 */
export function parseSearchQuery(
  raw: string,
  now: Date = new Date(),
): ParsedSearchQuery {
  const tokens: QualifierToken[] = [];
  const freeParts: string[] = [];
  const filters: ParsedQualifierFilters = {
    categories: [],
    excludeCategories: [],
    sources: [],
    excludeSources: [],
    formats: [],
    authors: [],
    titles: [],
  };

  if (!raw) {
    return { freeText: '', tokens, filters };
  }

  const tokenRe = /(-?[a-zA-Z]+:(?:"[^"]*"|'[^']*'|[^\s]+)|"[^"]*"|'[^']*'|[^\s]+)/g;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(raw)) !== null) {
    const piece = match[1];
    const start = match.index;
    const end = start + piece.length;

    const qualMatch = /^(-?)([a-zA-Z]+):(.*)$/.exec(piece);
    if (!qualMatch) {
      freeParts.push(piece);
      continue;
    }

    const negated = qualMatch[1] === '-';
    const rawKey = qualMatch[2].toLowerCase();
    const canonicalKey = KNOWN_KEYS.get(rawKey);
    if (!canonicalKey) {
      // Preserve non-qualifier tokens like "Phys.Rev.D76:013009" or "O(n):"
      freeParts.push(piece);
      continue;
    }

    let rawValue = qualMatch[3];
    if (
      (rawValue.startsWith('"') && rawValue.endsWith('"') && rawValue.length >= 2) ||
      (rawValue.startsWith("'") && rawValue.endsWith("'") && rawValue.length >= 2)
    ) {
      rawValue = rawValue.slice(1, -1);
    }
    const value = rawValue.trim();
    if (!value) {
      freeParts.push(piece);
      continue;
    }

    let recognized = true;

    if (canonicalKey === 'cat') {
      const list = splitList(value);
      if (negated) {
        filters.excludeCategories.push(...list);
      } else {
        filters.categories.push(...list);
      }
    } else if (canonicalKey === 'source') {
      const list = splitList(value).map((s) => s.toLowerCase());
      if (negated) {
        filters.excludeSources.push(...list);
      } else {
        filters.sources.push(...list);
      }
    } else if (canonicalKey === 'format' && !negated) {
      const list = splitList(value)
        .map((s) => s.toLowerCase() as ItemFormat)
        .filter((f) => VALID_FORMATS.has(f));
      if (list.length > 0) {
        filters.formats.push(...list);
      } else {
        recognized = false;
      }
    } else if (canonicalKey === 'lang' && !negated) {
      filters.language = value.toLowerCase();
    } else if (canonicalKey === 'author' && !negated) {
      filters.authors.push(value);
    } else if (canonicalKey === 'title' && !negated) {
      filters.titles.push(value);
    } else if (canonicalKey === 'id' && !negated) {
      filters.id = value;
    } else if (canonicalKey === 'month' && !negated) {
      filters.yearMonth = value;
    } else if (canonicalKey === 'after' && !negated) {
      const iso = normalizeDateBound(value, 'start', now);
      if (iso) {
        filters.publishedAfter = iso;
      } else {
        recognized = false;
      }
    } else if (canonicalKey === 'before' && !negated) {
      const iso = normalizeDateBound(value, 'end', now);
      if (iso) {
        filters.publishedBefore = iso;
      } else {
        recognized = false;
      }
    } else if (canonicalKey === 'is') {
      const flag = value.toLowerCase();
      if (flag === 'downloaded') {
        filters.downloadedOnly = !negated;
      } else if (flag === 'doi') {
        filters.hasDoi = !negated;
      } else if (flag === 'journal') {
        filters.hasJournal = !negated;
      } else {
        recognized = false;
      }
    } else if (canonicalKey === 'sort' && !negated) {
      const sortVal = value.toLowerCase() as PaperSortOrder;
      if (VALID_SORTS.has(sortVal)) {
        filters.sort = sortVal;
      } else {
        recognized = false;
      }
    } else {
      recognized = false;
    }

    if (recognized) {
      tokens.push({ raw: piece, key: canonicalKey, value, negated, start, end });
    } else {
      freeParts.push(piece);
    }
  }

  return {
    freeText: freeParts.join(' ').replace(/\s+/g, ' ').trim(),
    tokens,
    filters,
  };
}

export function removeQualifierToken(
  raw: string,
  token: QualifierToken,
): string {
  const before = raw.slice(0, token.start);
  const after = raw.slice(token.end);
  return `${before} ${after}`.replace(/\s+/g, ' ').trim();
}

export function mergeParsedQualifiers(
  query: PaperQuery,
  now: Date = new Date(),
): PaperQuery {
  if (!query.q) {
    return query;
  }
  const parsed = parseSearchQuery(query.q, now);
  if (parsed.tokens.length === 0) {
    return query;
  }

  const f = parsed.filters;
  const mergedCategories = Array.from(
    new Set([
      ...(query.categories ?? []),
      ...(query.category?.trim() ? [query.category.trim()] : []),
      ...f.categories,
    ]),
  );
  const mergedExclude = Array.from(
    new Set([...(query.excludeCategories ?? []), ...f.excludeCategories]),
  );

  const authorParts = [
    ...(query.author?.trim() ? [query.author.trim()] : []),
    ...f.authors,
  ];
  const mergedAuthor = authorParts.length > 0 ? authorParts.join(' ') : undefined;

  const titleParts = [
    ...(query.title?.trim() ? [query.title.trim()] : []),
    ...f.titles,
  ];
  const mergedTitle = titleParts.length > 0 ? titleParts.join(' ') : undefined;

  const extraFreeParts: string[] = [];
  if (parsed.freeText) extraFreeParts.push(parsed.freeText);
  if (f.id) extraFreeParts.push(f.id);

  let nextField = query.field;
  if (!parsed.freeText && f.id && !mergedTitle && !mergedAuthor) {
    nextField = 'id';
  }

  return {
    ...query,
    q: extraFreeParts.length > 0 ? extraFreeParts.join(' ') : undefined,
    field: nextField,
    category: undefined,
    categories: mergedCategories.length > 0 ? mergedCategories : undefined,
    excludeCategories: mergedExclude.length > 0 ? mergedExclude : undefined,
    author: mergedAuthor,
    title: mergedTitle,
    yearMonth: query.yearMonth ?? f.yearMonth,
    publishedAfter: query.publishedAfter ?? f.publishedAfter,
    publishedBefore: query.publishedBefore ?? f.publishedBefore,
    hasDoi: f.hasDoi === true ? true : query.hasDoi,
    noDoi: f.hasDoi === false ? true : query.noDoi,
    hasJournal: f.hasJournal === true ? true : query.hasJournal,
    noJournal: f.hasJournal === false ? true : query.noJournal,
    downloadedOnly: f.downloadedOnly === true ? true : query.downloadedOnly,
    excludeDownloaded:
      f.downloadedOnly === false ? true : query.excludeDownloaded,
    sort: f.sort ?? query.sort,
  };
}

export function mergeUnifiedQualifiers(
  query: UnifiedLibraryQuery,
  now: Date = new Date(),
): UnifiedLibraryQuery {
  if (!query.q) {
    return query;
  }
  const parsed = parseSearchQuery(query.q, now);
  if (parsed.tokens.length === 0) {
    return query;
  }

  const f = parsed.filters;
  const sources = Array.from(
    new Set([...(query.sources ?? []), ...f.sources]),
  );
  const excludeSources = Array.from(
    new Set([...(query.excludeSources ?? []), ...f.excludeSources]),
  );
  const formats = Array.from(
    new Set([...(query.formats ?? []), ...f.formats]),
  );
  const authorParts = [
    ...(query.author?.trim() ? [query.author.trim()] : []),
    ...f.authors,
  ];
  const titleParts = [
    ...(query.title?.trim() ? [query.title.trim()] : []),
    ...f.titles,
  ];
  const extraFree = [parsed.freeText, f.id].filter(Boolean).join(' ').trim();

  const excludeFacets = Array.from(
    new Set([...(query.excludeFacets ?? []), ...f.excludeCategories]),
  );

  return {
    ...query,
    q: extraFree || undefined,
    sources: sources.length > 0 ? sources : undefined,
    excludeSources: excludeSources.length > 0 ? excludeSources : undefined,
    formats: formats.length > 0 ? formats : undefined,
    language: query.language ?? f.language,
    facet: query.facet ?? (f.categories.length > 0 ? f.categories[0] : undefined),
    excludeFacets: excludeFacets.length > 0 ? excludeFacets : undefined,
    author: authorParts.length > 0 ? authorParts.join(' ') : undefined,
    title: titleParts.length > 0 ? titleParts.join(' ') : undefined,
    yearMonth: query.yearMonth ?? f.yearMonth,
    publishedAfter: query.publishedAfter ?? f.publishedAfter,
    publishedBefore: query.publishedBefore ?? f.publishedBefore,
    hasDoi: f.hasDoi === true ? true : query.hasDoi,
    noDoi: f.hasDoi === false ? true : query.noDoi,
    hasJournal: f.hasJournal === true ? true : query.hasJournal,
    noJournal: f.hasJournal === false ? true : query.noJournal,
    downloadedOnly: f.downloadedOnly === true ? true : query.downloadedOnly,
    excludeDownloaded:
      f.downloadedOnly === false ? true : query.excludeDownloaded,
    sort: f.sort ?? query.sort,
  };
}
