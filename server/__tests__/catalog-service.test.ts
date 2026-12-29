import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CatalogService } from '../catalog-service.ts';
import { buildSqliteIndex } from '../sqlite-core.mjs';

describe('CatalogService', () => {
  let tempDir = '';
  let sourcePath = '';
  let cacheDir = '';

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'arxiv-service-'));
    cacheDir = path.join(tempDir, 'cache');
    sourcePath = path.join(tempDir, 'snapshot.json');
    writeFileSync(
      sourcePath,
      [
        {
          id: '0704.0001',
          submitter: 'Pavel',
          authors: 'Pavel Nadolsky',
          title: 'Prompt diphoton production',
          comments: '37 pages',
          'journal-ref': null,
          doi: null,
          'report-no': null,
          categories: 'hep-ph',
          license: null,
          abstract: 'Test abstract.',
          versions: [{ version: 'v1', created: 'Mon, 2 Apr 2007 19:18:42 GMT' }],
          update_date: '2008-11-26',
        },
        {
          id: '2612.00001',
          submitter: 'Alice',
          authors: 'Alice Smith',
          title: 'Not yet downloaded paper',
          comments: '5 pages',
          'journal-ref': null,
          doi: null,
          'report-no': null,
          categories: 'cs.LG',
          license: null,
          abstract: 'Only metadata present.',
          versions: [{ version: 'v1', created: 'Thu, 24 Dec 2026 12:00:00 GMT' }],
          update_date: '2026-12-25',
        },
      ]
        .map((p) => JSON.stringify(p))
        .join('\n') + '\n',
      'utf8',
    );
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('serves in streaming mode immediately, upgrades to indexed mode, and filters downloadedOnly', async () => {
    const pdfDir = path.join(cacheDir, 'pdfs');
    const service = new CatalogService({
      metadataPath: sourcePath,
      cacheDir,
      localPdfDir: pdfDir,
      autoIndex: false,
    });
    try {
      expect(service.getStatus().mode).toBe('streaming');
      const streamed = await service.queryPapers({ page: 1, pageSize: 10 });
      expect(streamed.mode).toBe('streaming');
      expect(streamed.items[0].id).toBe('2612.00001');

      const noneDownloadedStream = await service.queryPapers({ downloadedOnly: true });
      expect(noneDownloadedStream.total).toBe(0);

      const savedPdf = path.join(pdfDir, 'arxiv', 'arxiv', 'pdf', '0704', '0704.0001v1.pdf');
      mkdirSync(path.dirname(savedPdf), { recursive: true });
      writeFileSync(savedPdf, Buffer.from('%PDF-1.5 local'));

      const someDownloadedStream = await service.queryPapers({ downloadedOnly: true });
      expect(someDownloadedStream.items.map((p) => p.id)).toEqual(['0704.0001']);

      await buildSqliteIndex({ sourcePath, dbPath: service.dbPath });
      expect(service.refreshReaderFromDisk()).toBe(true);
      expect(service.getStatus().mode).toBe('indexed');

      const indexed = await service.queryPapers({ q: 'diphoton' });
      expect(indexed.mode).toBe('indexed');
      expect(indexed.total).toBe(1);
      expect(indexed.items[0].id).toBe('0704.0001');

      const downloadedIndexed = await service.queryPapers({ downloadedOnly: true });
      expect(downloadedIndexed.mode).toBe('indexed');
      expect(downloadedIndexed.total).toBe(1);
      expect(downloadedIndexed.items.map((p) => p.id)).toEqual(['0704.0001']);
    } finally {
      await service.dispose();
    }
  });
});
