import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
      `${JSON.stringify({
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
      })}\n`,
      'utf8',
    );
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('serves in streaming mode immediately and upgrades to indexed mode', async () => {
    const service = new CatalogService({
      metadataPath: sourcePath,
      cacheDir,
      autoIndex: false,
    });
    try {
      expect(service.getStatus().mode).toBe('streaming');
      const streamed = await service.queryPapers({ page: 1, pageSize: 10 });
      expect(streamed.mode).toBe('streaming');
      expect(streamed.items[0].id).toBe('0704.0001');

      await buildSqliteIndex({ sourcePath, dbPath: service.dbPath });
      expect(service.refreshReaderFromDisk()).toBe(true);
      expect(service.getStatus().mode).toBe('indexed');

      const indexed = await service.queryPapers({ q: 'diphoton' });
      expect(indexed.mode).toBe('indexed');
      expect(indexed.total).toBe(1);
      expect(indexed.items[0].id).toBe('0704.0001');
    } finally {
      await service.dispose();
    }
  });
});
