import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ARXIV_KAGGLE_DATASET_URL } from '../types.ts';
import { CatalogService } from '../catalog-service.ts';
import { LibraryHub } from '../catalogues/library-hub.ts';
import { createStandaloneFetchHandler } from '../standalone-handler.ts';

function makeSnapshot(filePath: string, papers: Array<{ id: string; title: string }>) {
  const lines = papers.map((p) =>
    JSON.stringify({
      id: p.id,
      submitter: 'Test Author',
      authors: 'Test Author',
      title: p.title,
      comments: null,
      'journal-ref': null,
      doi: null,
      'report-no': null,
      categories: 'cs.LG',
      license: null,
      abstract: `Abstract for ${p.title}`,
      versions: [{ version: 'v1', created: 'Mon, 1 Jan 2024 00:00:00 GMT' }],
      update_date: '2024-01-01',
    }),
  );
  writeFileSync(filePath, `${lines.join('\n')}\n`, 'utf8');
}

describe('arXiv settings persistence and API', () => {
  const tempDirs: string[] = [];

  const createTempDir = () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'talamasca-arxiv-settings-'));
    tempDirs.push(dir);
    return dir;
  };

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('persists updated metadataPath, reloads index, and respects allowPersistedSettings', async () => {
    const dir = createTempDir();
    const cacheDir = path.join(dir, 'cache');
    const snapA = path.join(dir, 'snap-a.json');
    const snapB = path.join(dir, 'snap-b.json');

    makeSnapshot(snapA, [{ id: '2401.00001', title: 'Alpha Paper' }]);
    makeSnapshot(snapB, [{ id: '2402.00002', title: 'Beta Paper' }]);

    const svc = new CatalogService({
      metadataPath: snapA,
      cacheDir,
      autoIndex: false,
      useWorker: false,
    });

    try {
      const initial = svc.getArxivSettings();
      expect(initial.metadataPath).toBe(path.resolve(snapA));
      expect(initial.exists).toBe(true);
      expect(initial.kaggleUrl).toBe(ARXIV_KAGGLE_DATASET_URL);

      await expect(
        svc.setMetadataPath(path.join(dir, 'does-not-exist.json')),
      ).rejects.toThrow(/Invalid metadata snapshot path/);
      // Existing path remains intact after failed validation
      expect(svc.getArxivSettings().metadataPath).toBe(path.resolve(snapA));

      const updated = await svc.setMetadataPath(snapB, { autoRebuild: false });
      expect(updated.metadataPath).toBe(path.resolve(snapB));
      expect(updated.exists).toBe(true);

      const savedJson = JSON.parse(
        readFileSync(path.join(cacheDir, 'arxiv-settings.json'), 'utf8'),
      ) as { metadataPath: string };
      expect(savedJson.metadataPath).toBe(path.resolve(snapB));

      const queried = await svc.queryPapers({ pageSize: 10 });
      expect(queried.items.map((p) => p.id)).toEqual(['2402.00002']);
    } finally {
      await svc.dispose();
    }

    // New service picks up persisted path by default
    const restored = new CatalogService({
      metadataPath: snapA,
      cacheDir,
      autoIndex: false,
      useWorker: false,
    });
    try {
      expect(restored.metadataPath).toBe(path.resolve(snapB));
    } finally {
      await restored.dispose();
    }

    // Explicit override ignores persisted path
    const overridden = new CatalogService({
      metadataPath: snapA,
      cacheDir,
      autoIndex: false,
      useWorker: false,
      allowPersistedSettings: false,
    });
    try {
      expect(overridden.metadataPath).toBe(path.resolve(snapA));
    } finally {
      await overridden.dispose();
    }
  });

  it('inspects candidate paths without mutating state (validate endpoint)', async () => {
    const dir = createTempDir();
    const cacheDir = path.join(dir, 'cache');
    const snap = path.join(dir, 'snap.json');
    const junk = path.join(dir, 'junk.json');
    const empty = path.join(dir, 'empty.json');
    makeSnapshot(snap, [{ id: '2401.00001', title: 'Alpha   Paper' }]);
    writeFileSync(junk, 'not json at all\n', 'utf8');
    writeFileSync(empty, '', 'utf8');

    const svc = new CatalogService({
      metadataPath: snap,
      cacheDir,
      autoIndex: false,
      useWorker: false,
    });
    const hub = new LibraryHub({ service: svc });
    const handler = createStandaloneFetchHandler({
      service: svc,
      hub,
      localPdfDir: path.join(cacheDir, 'pdfs'),
      assets: {},
      readAsset: async () => null,
    });

    try {
      const ok = svc.inspectMetadataPath(snap);
      expect(ok.valid).toBe(true);
      expect(ok.firstRecord).toEqual({ id: '2401.00001', title: 'Alpha Paper' });
      expect(ok.sizeBytes).toBeGreaterThan(0);

      expect(svc.inspectMetadataPath(path.join(dir, 'missing.json'))).toMatchObject({
        valid: false,
        exists: false,
        reason: 'File not found.',
      });
      expect(svc.inspectMetadataPath(dir)).toMatchObject({
        valid: false,
        reason: 'Path is not a regular file.',
      });
      expect(svc.inspectMetadataPath(empty).reason).toBe('File is empty.');
      expect(svc.inspectMetadataPath(junk).valid).toBe(false);
      expect(svc.inspectMetadataPath('   ').valid).toBe(false);

      const res = await handler(
        new Request('http://127.0.0.1/api/settings/arxiv/validate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ metadataPath: snap }),
        }),
      );
      expect(res.status).toBe(200);
      expect(((await res.json()) as { valid: boolean }).valid).toBe(true);

      const bad = await handler(
        new Request('http://127.0.0.1/api/settings/arxiv/validate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        }),
      );
      expect(bad.status).toBe(400);

      // validation never changes the configured path
      expect(svc.metadataPath).toBe(path.resolve(snap));
    } finally {
      await hub.disposeAsync();
      await svc.dispose();
    }
  });

  it('serves GET and POST /api/settings/arxiv in standalone handler', async () => {
    const dir = createTempDir();
    const cacheDir = path.join(dir, 'cache');
    const snapA = path.join(dir, 'snap-a.json');
    const snapB = path.join(dir, 'snap-b.json');

    makeSnapshot(snapA, [{ id: '2401.00001', title: 'Alpha Paper' }]);
    makeSnapshot(snapB, [{ id: '2402.00002', title: 'Beta Paper' }]);

    const svc = new CatalogService({
      metadataPath: snapA,
      cacheDir,
      autoIndex: false,
      useWorker: false,
    });
    const hub = new LibraryHub({ service: svc });
    const handler = createStandaloneFetchHandler({
      service: svc,
      hub,
      localPdfDir: path.join(cacheDir, 'pdfs'),
      assets: {},
      readAsset: async () => null,
    });

    try {
      const getRes = await handler(new Request('http://127.0.0.1/api/settings/arxiv'));
      expect(getRes.status).toBe(200);
      const getBody = (await getRes.json()) as { metadataPath: string; kaggleUrl: string };
      expect(getBody.metadataPath).toBe(path.resolve(snapA));
      expect(getBody.kaggleUrl).toBe(ARXIV_KAGGLE_DATASET_URL);

      const badRes = await handler(
        new Request('http://127.0.0.1/api/settings/arxiv', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ metadataPath: path.join(dir, 'missing.json') }),
        }),
      );
      expect(badRes.status).toBe(400);

      const missingFieldRes = await handler(
        new Request('http://127.0.0.1/api/settings/arxiv', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        }),
      );
      expect(missingFieldRes.status).toBe(400);

      const okRes = await handler(
        new Request('http://127.0.0.1/api/settings/arxiv', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ metadataPath: snapB, rebuild: false }),
        }),
      );
      expect(okRes.status).toBe(200);
      const okBody = (await okRes.json()) as { metadataPath: string; exists: boolean };
      expect(okBody.metadataPath).toBe(path.resolve(snapB));
      expect(okBody.exists).toBe(true);
    } finally {
      await hub.disposeAsync();
      await svc.dispose();
    }
  });
});
