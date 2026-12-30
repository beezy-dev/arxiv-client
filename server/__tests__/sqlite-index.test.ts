import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ArxivPaper } from '../types.ts';
import {
  buildSqliteIndex,
  isIndexValid,
  sanitizeFtsQuery,
  SqliteCatalogReader,
} from '../sqlite-core.mjs';

const FIXTURE: ArxivPaper[] = [
  {
    id: '0704.0001',
    submitter: 'Pavel Nadolsky',
    authors: 'C. Balázs, E. L. Berger, P. M. Nadolsky',
    title: 'Calculation of prompt diphoton production cross sections',
    comments: '37 pages',
    'journal-ref': 'Phys.Rev.D76:013009,2007',
    doi: '10.1103/PhysRevD.76.013009',
    'report-no': null,
    categories: 'hep-ph',
    license: null,
    abstract: 'Perturbative quantum chromodynamics for photon pairs.',
    versions: [{ version: 'v1', created: 'Mon, 2 Apr 2007 19:18:42 GMT' }],
    update_date: '2008-11-26',
  },
  {
    id: '2003.01234',
    submitter: 'Alice Smith',
    authors: 'Alice Smith',
    title: 'Attention Is Scalable',
    comments: '10 pages',
    'journal-ref': null,
    doi: null,
    'report-no': null,
    categories: 'cs.LG cs.AI',
    license: null,
    abstract: 'Large transformer models trained on March 2020 corpora.',
    versions: [{ version: 'v1', created: 'Tue, 10 Mar 2020 10:00:00 GMT' }],
    update_date: '2020-03-12',
  },
  {
    id: 'gr-qc/9801108',
    submitter: 'Bob Researcher',
    authors: 'Bob Researcher',
    title: 'd-wave vortex cores in curved spacetime',
    comments: '8 pages',
    'journal-ref': 'PRB 1998',
    doi: '10.1103/PhysRevB.98.0001',
    'report-no': null,
    categories: 'gr-qc cond-mat.supr-con',
    license: null,
    abstract: 'Analysis of d-wave symmetry and relativistic corrections.',
    versions: [{ version: 'v1', created: 'Wed, 14 Jan 1998 08:00:00 GMT' }],
    update_date: '2009-10-31',
  },
];

describe('sqlite-core FTS5 indexer and reader', () => {
  let tempDir = '';
  let sourcePath = '';
  let dbPath = '';
  let reader: SqliteCatalogReader | null = null;

  beforeEach(async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'arxiv-sqlite-'));
    sourcePath = path.join(tempDir, 'snapshot.json');
    dbPath = path.join(tempDir, 'index.sqlite');
    writeFileSync(
      sourcePath,
      `${FIXTURE.map((p) => JSON.stringify(p)).join('\n')}\n`,
      'utf8',
    );
    await buildSqliteIndex({ sourcePath, dbPath, batchSize: 2 });
    reader = new SqliteCatalogReader(dbPath, sourcePath);
  });

  afterEach(() => {
    reader?.close();
    reader = null;
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('sanitizes FTS5 queries with special characters', () => {
    expect(sanitizeFtsQuery('hep-ph')).toBe('"hep-ph"');
    expect(sanitizeFtsQuery('d-wave core', 'title')).toBe(
      'title:"d-wave" AND title:"core"',
    );
    expect(sanitizeFtsQuery('gr-qc/9801108', 'id')).toBe('id:"gr-qc/9801108"');
    expect(sanitizeFtsQuery('  "   "  ')).toBe('');
  });

  it('reports valid index metadata and total count', () => {
    expect(isIndexValid(dbPath, sourcePath)).toBe(true);
    expect(reader?.getTotalCount()).toBe(3);
  });

  it('handles FTS5 search, special characters, diacritics, and hydration', async () => {
    const byId = await reader!.queryPapers({ q: 'gr-qc/9801108' });
    expect(byId.items.map((p) => p.id)).toEqual(['gr-qc/9801108']);

    const byHyphen = await reader!.queryPapers({ q: 'd-wave' });
    expect(byHyphen.items.map((p) => p.id)).toEqual(['gr-qc/9801108']);

    // remove_diacritics 2 matches "Balazs" against "Balázs"
    const byAuthor = await reader!.queryPapers({ q: 'Balazs', field: 'authors' });
    expect(byAuthor.items.map((p) => p.id)).toEqual(['0704.0001']);
    expect(byAuthor.items[0].authors).toContain('Balázs');
  });

  it('filters by category, yearMonth (both YYYY-MM and YYMM), DOI, and journal', async () => {
    const byYm = await reader!.queryPapers({ yearMonth: '2020-03' });
    expect(byYm.items.map((p) => p.id)).toEqual(['2003.01234']);

    const byYymm = await reader!.queryPapers({ yearMonth: '0704' });
    expect(byYymm.items.map((p) => p.id)).toEqual(['0704.0001']);

    const byCat = await reader!.queryPapers({ category: 'cs.LG' });
    expect(byCat.items.map((p) => p.id)).toEqual(['2003.01234']);

    const byJournal = await reader!.queryPapers({ hasJournal: true });
    expect(byJournal.total).toBe(2);
  });

  it('defaults to latest published first and supports oldest sorting and top categories', async () => {
    const defaultOrder = await reader!.queryPapers({});
    // 0704.0001 (published 2007, updated 2008) MUST precede gr-qc/9801108 (published 1998, updated 2009)
    expect(defaultOrder.items.map((p) => p.id)).toEqual([
      '2003.01234',
      '0704.0001',
      'gr-qc/9801108',
    ]);

    const newest = await reader!.queryPapers({ sort: 'newest' });
    expect(newest.items.map((p) => p.id)).toEqual([
      '2003.01234',
      '0704.0001',
      'gr-qc/9801108',
    ]);

    const oldest = await reader!.queryPapers({ sort: 'oldest' });
    expect(oldest.items.map((p) => p.id)).toEqual([
      'gr-qc/9801108',
      '0704.0001',
      '2003.01234',
    ]);

    const cats = reader!.getTopCategories(10);
    expect(cats.length).toBeGreaterThanOrEqual(4);
    expect(cats.every((c) => c.count === 1)).toBe(true);

    const exact = await reader!.getPaperById('2003.01234');
    expect(exact?.title).toBe('Attention Is Scalable');
  });

  it('filters by an explicit ids allowlist via json_each', async () => {
    const empty = await reader!.queryPapers({ ids: [] });
    expect(empty.total).toBe(0);
    expect(empty.items).toEqual([]);

    const subset = await reader!.queryPapers({ ids: ['gr-qc/9801108', '0704.0001'] });
    expect(subset.total).toBe(2);
    expect(subset.items.map((p) => p.id)).toEqual(['0704.0001', 'gr-qc/9801108']);
  });

  it('supports multi-category, excludeCategories, published date bounds, author, and offset', async () => {
    const multiCat = await reader!.queryPapers({ categories: ['cs.LG', 'hep-ph'] });
    expect(multiCat.items.map((p) => p.id)).toEqual(['2003.01234', '0704.0001']);

    const excluded = await reader!.queryPapers({ excludeCategories: ['hep-ph'] });
    expect(excluded.items.map((p) => p.id)).toEqual(['2003.01234', 'gr-qc/9801108']);

    const after = await reader!.queryPapers({ publishedAfter: '2007-01-01' });
    expect(after.items.map((p) => p.id)).toEqual(['2003.01234', '0704.0001']);

    const before = await reader!.queryPapers({ publishedBefore: '2008-01-01' });
    expect(before.items.map((p) => p.id)).toEqual(['0704.0001', 'gr-qc/9801108']);

    const byAuthor = await reader!.queryPapers({ author: 'Balazs' });
    expect(byAuthor.items.map((p) => p.id)).toEqual(['0704.0001']);

    const paged = await reader!.queryPapers({ offset: 1, pageSize: 1 });
    expect(paged.items.map((p) => p.id)).toEqual(['0704.0001']);
    expect(paged.hasMore).toBe(true);
  });
});
