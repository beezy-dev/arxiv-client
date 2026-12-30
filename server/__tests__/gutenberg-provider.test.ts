import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PassageStore } from '../passage-store.ts';
import { GutenbergProvider, parseCsvRows } from '../catalogues/gutenberg-provider.ts';

describe('gutenberg-provider', () => {
  let tempDir = '';
  let passageStore: PassageStore;
  let provider: GutenbergProvider;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'talamasca-gb-'));
    passageStore = new PassageStore(path.join(tempDir, 'passages.sqlite'));
    provider = new GutenbergProvider({ cacheDir: tempDir, passageStore });
  });

  afterEach(() => {
    provider.close();
    passageStore.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('parses RFC-4180 CSV with quoted commas and multiline fields', () => {
    const csv = 'Text#,Type,Issued,Title,Language,Authors,Subjects,LoCC,Bookshelves\n1342,Text,1998-06-01,"Pride and\nPrejudice",en,"Austen, Jane","England -- Fiction; Love stories",PR,"Best Books Ever; Browsing: Literature"';
    const rows = parseCsvRows(csv);
    expect(rows.length).toBe(2);
    expect(rows[1][3]).toBe('Pride and\nPrejudice');
    expect(rows[1][5]).toBe('Austen, Jane');
  });

  it('imports CSV, searches books & facets, and downloads/indexes TXT on demand', async () => {
    const csvPath = path.join(tempDir, 'pg_catalog.csv');
    writeFileSync(
      csvPath,
      [
        'Text#,Type,Issued,Title,Language,Authors,Subjects,LoCC,Bookshelves',
        '1342,Text,1998-06-01,"Pride and Prejudice",en,"Austen, Jane","Courtship; England",PR,"Best Books Ever"',
        '1661,Text,1999-03-01,"The Adventures of Sherlock Holmes",en,"Doyle, Arthur Conan","Detective stories",PR,"Detective Fiction; Best Books Ever"',
      ].join('\n'),
      'utf8',
    );

    const imported = provider.importCatalogCsvFile(csvPath);
    expect(imported).toBe(2);
    expect(provider.getSummary().itemCount).toBe(2);

    const facets = provider.getFacets(10);
    expect(facets[0].value).toBe('Best Books Ever');
    expect(facets[0].count).toBe(2);

    const hits = provider.queryItems({ q: 'Sherlock' });
    expect(hits.total).toBe(1);
    expect(hits.items[0].canonicalId).toBe('gutenberg:1661');
    expect(hits.items[0].downloaded).toBe(false);

    const fakeTxt = [
      '*** START OF THE PROJECT GUTENBERG EBOOK SHERLOCK ***',
      'CHAPTER I',
      'To Sherlock Holmes she is always the woman with the amber locket.',
      '*** END OF THE PROJECT GUTENBERG EBOOK SHERLOCK ***',
    ].join('\n');
    const fakeFetch = vi.fn().mockResolvedValueOnce(
      new Response(fakeTxt, { status: 200 }),
    );

    const dl = await provider.downloadBook('1661', 'txt', fakeFetch as unknown as typeof fetch);
    expect(dl.format).toBe('txt');
    expect(provider.getItem('1661')?.downloaded).toBe(true);

    const passageHits = passageStore.searchPassages({
      q: 'amber locket',
      catalogueId: 'gutenberg',
    });
    expect(passageHits.total).toBe(1);
    expect(passageHits.items[0].canonicalId).toBe('gutenberg:1661');

    const content = await provider.getBookContent('1661', 'txt');
    expect(content?.pages[0].markdown).toContain('amber locket');

    // Body-only passage search finds downloaded book even though "amber locket" is absent from metadata
    const bodyHit = provider.queryItems({ q: 'amber locket' });
    expect(bodyHit.total).toBe(1);
    expect(bodyHit.items[0].canonicalId).toBe('gutenberg:1661');

    // Date bounds & format-filtered downloadedOnly
    expect(provider.queryItems({ publishedAfter: '1999-01-01' }).total).toBe(1);
    expect(provider.queryItems({ publishedBefore: '1998-12-31' }).total).toBe(1);
    expect(provider.queryItems({ yearMonth: '1999-03' }).total).toBe(1);
    expect(provider.queryItems({ downloadedOnly: true, formats: ['epub'] }).total).toBe(0);
    expect(provider.queryItems({ downloadedOnly: true, formats: ['txt'] }).total).toBe(1);

    // Duplicate book_id rows in CSV are deduplicated to keep FTS rowid 1:1
    const dupCsv = [
      'Text#,Type,Issued,Title,Language,Authors,Subjects,LoCC,Bookshelves',
      '99,Text,2001-01-01,"First Copy",en,"Author A","Sci-Fi",PZ,"Classics"',
      '99,Text,2001-01-01,"Duplicate Copy",en,"Author A","Sci-Fi",PZ,"Classics"',
    ].join('\n');
    expect(provider.importCatalogCsvText(dupCsv)).toBe(1);
    expect(provider.getSummary().itemCount).toBe(1);
  });
});
