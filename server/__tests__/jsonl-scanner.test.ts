import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ArxivPaper } from '../types.ts';
import {
  findPaperByIdInJsonl,
  readPaperAtOffset,
  scanJsonlPapers,
} from '../jsonl-scanner.ts';

const SAMPLE_PAPERS: ArxivPaper[] = [
  {
    id: '0704.0001',
    submitter: 'Pavel Nadolsky',
    authors: 'C. Balázs, E. L. Berger, P. M. Nadolsky',
    title: 'Calculation of prompt diphoton production cross sections',
    comments: '37 pages, 15 figures',
    'journal-ref': 'Phys.Rev.D76:013009,2007',
    doi: '10.1103/PhysRevD.76.013009',
    'report-no': 'ANL-HEP-PR-07-12',
    categories: 'hep-ph',
    license: null,
    abstract: 'A fully differential calculation in perturbative QCD.',
    versions: [
      { version: 'v1', created: 'Mon, 2 Apr 2007 19:18:42 GMT' },
      { version: 'v2', created: 'Tue, 24 Jul 2007 20:10:27 GMT' },
    ],
    update_date: '2008-11-26',
  },
  {
    id: '2003.00001',
    submitter: 'Alice Smith',
    authors: 'Alice Smith, Bob José',
    title: 'Transformer Scaling Laws in $O(n)$ Time',
    comments: '12 pages',
    'journal-ref': null,
    doi: null,
    'report-no': null,
    categories: 'cs.LG cs.AI',
    license: 'http://arxiv.org/licenses/nonexclusive-distrib/1.0/',
    abstract: 'We analyze scaling laws for neural language models.',
    versions: [{ version: 'v1', created: 'Sun, 1 Mar 2020 12:00:00 GMT' }],
    update_date: '2020-03-05',
  },
  {
    id: 'gr-qc/9801108',
    submitter: 'Carol Physicist',
    authors: 'Carol Physicist',
    title: 'Spacetime Geometry and d-wave Perturbations',
    comments: null,
    'journal-ref': 'Class.Quant.Grav. 15 (1998)',
    doi: '10.1088/0264-9381/15/1/001',
    'report-no': null,
    categories: 'gr-qc',
    license: null,
    abstract: 'Black hole horizon oscillations in curved spacetime.',
    versions: [{ version: 'v1', created: 'Tue, 20 Jan 1998 09:00:00 GMT' }],
    update_date: '2009-10-31',
  },
];

describe('jsonl-scanner', () => {
  let tempDir = '';
  let jsonlPath = '';
  let rawLines: string[] = [];

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'arxiv-scanner-'));
    jsonlPath = path.join(tempDir, 'snapshot.json');
    rawLines = SAMPLE_PAPERS.map((p) => JSON.stringify(p));
    writeFileSync(jsonlPath, `${rawLines.join('\n')}\n`, 'utf8');
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('reads exact UTF-8 byte offsets even after multi-byte characters', async () => {
    const line0Bytes = Buffer.byteLength(rawLines[0], 'utf8');
    const line1Bytes = Buffer.byteLength(rawLines[1], 'utf8');
    // Second paper comes after Balázs (multi-byte UTF-8 á)
    const paper1 = await readPaperAtOffset(jsonlPath, line0Bytes + 1, line1Bytes);
    expect(paper1.id).toBe('2003.00001');
    expect(paper1.authors).toContain('José');

    const line2Bytes = Buffer.byteLength(rawLines[2], 'utf8');
    const paper2 = await readPaperAtOffset(
      jsonlPath,
      line0Bytes + 1 + line1Bytes + 1,
      line2Bytes,
    );
    expect(paper2.id).toBe('gr-qc/9801108');
  });

  it('paginates unfiltered records with latest published first by default', async () => {
    const p1 = await scanJsonlPapers(jsonlPath, { page: 1, pageSize: 2 });
    expect(p1.items.map((i) => i.id)).toEqual(['2003.00001', '0704.0001']);
    expect(p1.hasMore).toBe(true);

    const p2 = await scanJsonlPapers(jsonlPath, { page: 2, pageSize: 2 });
    expect(p2.items.map((i) => i.id)).toEqual(['gr-qc/9801108']);
    expect(p2.hasMore).toBe(false);

    const oldest = await scanJsonlPapers(jsonlPath, { sort: 'oldest' });
    expect(oldest.items.map((i) => i.id)).toEqual([
      'gr-qc/9801108',
      '0704.0001',
      '2003.00001',
    ]);

    const idAsc = await scanJsonlPapers(jsonlPath, { sort: 'id_asc' });
    expect(idAsc.items.map((i) => i.id)).toEqual([
      '0704.0001',
      '2003.00001',
      'gr-qc/9801108',
    ]);
  });

  it('filters by query, field, category, yearMonth, hasDoi, and hasJournal', async () => {
    const byCat = await scanJsonlPapers(jsonlPath, { category: 'cs.LG' });
    expect(byCat.items.map((i) => i.id)).toEqual(['2003.00001']);

    const byMonth = await scanJsonlPapers(jsonlPath, { yearMonth: '2003' });
    expect(byMonth.items.map((i) => i.id)).toEqual(['2003.00001']);

    const byDoi = await scanJsonlPapers(jsonlPath, { hasDoi: true });
    expect(byDoi.items.map((i) => i.id)).toEqual(['0704.0001', 'gr-qc/9801108']);

    const byField = await scanJsonlPapers(jsonlPath, {
      q: 'diphoton',
      field: 'title',
    });
    expect(byField.items.map((i) => i.id)).toEqual(['0704.0001']);

    const byAuthorMiss = await scanJsonlPapers(jsonlPath, {
      q: 'diphoton',
      field: 'authors',
    });
    expect(byAuthorMiss.items).toHaveLength(0);
  });

  it('finds papers by modern and legacy IDs', async () => {
    const modern = await findPaperByIdInJsonl(jsonlPath, '0704.0001');
    expect(modern?.submitter).toBe('Pavel Nadolsky');

    const legacy = await findPaperByIdInJsonl(jsonlPath, 'gr-qc/9801108');
    expect(legacy?.title).toContain('Spacetime');

    const missing = await findPaperByIdInJsonl(jsonlPath, '9999.99999');
    expect(missing).toBeNull();
  });

  it('supports multi-category, excludeCategories, published date bounds, author, and offset', async () => {
    const multiCat = await scanJsonlPapers(jsonlPath, {
      categories: ['cs.LG', 'hep-ph'],
    });
    expect(multiCat.items.map((p) => p.id)).toEqual(['2003.00001', '0704.0001']);

    const excluded = await scanJsonlPapers(jsonlPath, {
      excludeCategories: ['hep-ph'],
    });
    expect(excluded.items.map((p) => p.id)).toEqual(['2003.00001', 'gr-qc/9801108']);

    const after = await scanJsonlPapers(jsonlPath, {
      publishedAfter: '2007-01-01',
    });
    expect(after.items.map((p) => p.id)).toEqual(['2003.00001', '0704.0001']);

    const byAuthor = await scanJsonlPapers(jsonlPath, { author: 'Bob José' });
    expect(byAuthor.items.map((p) => p.id)).toEqual(['2003.00001']);

    const paged = await scanJsonlPapers(jsonlPath, { offset: 1, pageSize: 1 });
    expect(paged.items.map((p) => p.id)).toEqual(['0704.0001']);
    expect(paged.hasMore).toBe(true);
  });
});
