import { describe, expect, it } from 'vitest';
import {
  mergeParsedQualifiers,
  mergeUnifiedQualifiers,
  normalizeDateBound,
  parseSearchQuery,
  removeQualifierToken,
} from '../query-parser.ts';

describe('query-parser', () => {
  const fixedNow = new Date('2026-12-30T12:00:00.000Z');

  it('parses qualifiers, quoted values, lists, negation, and preserves free text', () => {
    const parsed = parseSearchQuery(
      'transformer cat:cs.LG,cs.AI -cat:hep-ph author:"Pavel Nadolsky" after:2025-01 before:30d is:downloaded is:doi -is:journal sort:newest',
      fixedNow,
    );

    expect(parsed.freeText).toBe('transformer');
    expect(parsed.filters).toEqual({
      categories: ['cs.LG', 'cs.AI'],
      excludeCategories: ['hep-ph'],
      sources: [],
      excludeSources: [],
      formats: [],
      authors: ['Pavel Nadolsky'],
      titles: [],
      publishedAfter: '2025-01-01',
      publishedBefore: '2026-11-30',
      downloadedOnly: true,
      hasDoi: true,
      hasJournal: false,
      sort: 'newest',
    });
    expect(parsed.tokens.length).toBe(9);
  });

  it('leaves non-qualifier colons untouched', () => {
    const parsed = parseSearchQuery('Phys.Rev.D76:013009 unknown:val O(n):', fixedNow);
    expect(parsed.tokens).toHaveLength(0);
    expect(parsed.freeText).toBe('Phys.Rev.D76:013009 unknown:val O(n):');
  });

  it('normalizes relative and partial date bounds', () => {
    expect(normalizeDateBound('2026-02', 'end', fixedNow)).toBe('2026-02-28');
    expect(normalizeDateBound('2024', 'start', fixedNow)).toBe('2024-01-01');
    expect(normalizeDateBound('1y', 'start', fixedNow)).toBe('2025-12-30');
    expect(normalizeDateBound('6m', 'start', fixedNow)).toBe('2026-06-30');
    expect(normalizeDateBound('bad', 'start', fixedNow)).toBeNull();
  });

  it('removes a single qualifier token cleanly', () => {
    const input = 'cat:cs.LG transformer -cat:hep-ph';
    const parsed = parseSearchQuery(input, fixedNow);
    expect(removeQualifierToken(input, parsed.tokens[1])).toBe(
      'cat:cs.LG transformer',
    );
  });

  it('merges parsed qualifiers with explicit PaperQuery fields', () => {
    const merged = mergeParsedQualifiers(
      {
        q: 'cat:cs.AI -cat:hep-ph author:Smith is:downloaded scaling',
        category: 'cs.LG',
      },
      fixedNow,
    );
    expect(merged.q).toBe('scaling');
    expect(merged.categories).toEqual(['cs.LG', 'cs.AI']);
    expect(merged.excludeCategories).toEqual(['hep-ph']);
    expect(merged.author).toBe('Smith');
    expect(merged.downloadedOnly).toBe(true);
  });

  it('gives inline sort precedence, keeps title separate, and enforces negated is: flags', () => {
    const merged = mergeParsedQualifiers(
      {
        q: 'title:diphoton quantum -is:doi -is:journal -is:downloaded sort:oldest',
        sort: 'newest',
      },
      fixedNow,
    );
    expect(merged.q).toBe('quantum');
    expect(merged.title).toBe('diphoton');
    expect(merged.sort).toBe('oldest');
    expect(merged.noDoi).toBe(true);
    expect(merged.noJournal).toBe(true);
    expect(merged.excludeDownloaded).toBe(true);
    expect(merged.hasDoi).toBeUndefined();
    expect(merged.hasJournal).toBeUndefined();
    expect(merged.downloadedOnly).toBeUndefined();
  });

  it('parses and merges multi-catalogue source, format, and language qualifiers', () => {
    const merged = mergeUnifiedQualifiers(
      { q: 'source:gutenberg,personal -source:arxiv format:epub,md lang:en mystery' },
      fixedNow,
    );
    expect(merged.q).toBe('mystery');
    expect(merged.sources).toEqual(['gutenberg', 'personal']);
    expect(merged.excludeSources).toEqual(['arxiv']);
    expect(merged.formats).toEqual(['epub', 'md']);
    expect(merged.language).toBe('en');
  });
});
