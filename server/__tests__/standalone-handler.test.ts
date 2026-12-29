import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CatalogService } from '../catalog-service.ts';
import {
  createStandaloneFetchHandler,
  getBrowserOpenCandidates,
  getMimeType,
  parseCliArgs,
} from '../standalone-handler.ts';

describe('standalone-handler', () => {
  let tempDir = '';
  let sourcePath = '';
  let cacheDir = '';
  let pdfDir = '';

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'arxiv-standalone-'));
    cacheDir = path.join(tempDir, 'cache');
    pdfDir = path.join(cacheDir, 'pdfs');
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
          title: 'Latest paper',
          comments: '10 pages',
          'journal-ref': null,
          doi: null,
          'report-no': null,
          categories: 'cs.LG',
          license: null,
          abstract: 'Latest research abstract.',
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

  it('parses CLI args, env vars, and execDir fallback', () => {
    const parsed = parseCliArgs(
      ['--port', '4123', '--app', '--no-open', '--no-index'],
      {
        cwd: '/work/empty',
        execDir: '/opt/arxiv',
        env: {},
        fileExists: (p) => p === '/opt/arxiv/arxiv-metadata-oai-snapshot.json',
      },
    );
    expect(parsed.port).toBe(4123);
    expect(parsed.host).toBe('127.0.0.1');
    expect(parsed.appMode).toBe(true);
    expect(parsed.openBrowser).toBe(false);
    expect(parsed.autoIndex).toBe(false);
    expect(parsed.metadataPath).toBe(
      '/opt/arxiv/arxiv-metadata-oai-snapshot.json',
    );
    expect(parsed.cacheDir).toBe('/work/empty/.arxiv-cache');
    expect(parsed.localPdfDir).toBe('/work/empty/.arxiv-cache/pdfs');

    const withEnv = parseCliArgs(['--help'], {
      cwd: '/work',
      env: {
        ARXIV_METADATA_PATH: './custom.json',
        ARXIV_CACHE_DIR: './c',
        ARXIV_PDF_DIR: './p',
        PORT: '8080',
      },
    });
    expect(withEnv.showHelp).toBe(true);
    expect(withEnv.metadataPath).toBe('/work/custom.json');
    expect(withEnv.cacheDir).toBe('/work/c');
    expect(withEnv.localPdfDir).toBe('/work/p');
    expect(withEnv.port).toBe(8080);
  });

  it('resolves MIME types and browser launch candidates', () => {
    expect(getMimeType('/index.html')).toContain('text/html');
    expect(getMimeType('/assets/app.mjs')).toContain('text/javascript');
    expect(getMimeType('/assets/font.woff2')).toBe('font/woff2');
    expect(getMimeType('/unknown.bin')).toBe('application/octet-stream');

    const linuxApp = getBrowserOpenCandidates('http://127.0.0.1:4000', 'linux', true);
    expect(linuxApp[0]).toEqual({
      cmd: 'google-chrome',
      args: ['--app=http://127.0.0.1:4000'],
    });
    expect(linuxApp[linuxApp.length - 1]).toEqual({
      cmd: 'xdg-open',
      args: ['http://127.0.0.1:4000'],
    });

    const macOpen = getBrowserOpenCandidates('http://127.0.0.1:4000', 'darwin', false);
    expect(macOpen).toEqual([{ cmd: 'open', args: ['http://127.0.0.1:4000'] }]);

    const winOpen = getBrowserOpenCandidates('http://127.0.0.1:4000', 'win32', false);
    expect(winOpen).toEqual([
      { cmd: 'cmd', args: ['/c', 'start', '', 'http://127.0.0.1:4000'] },
    ]);
  });

  it('serves embedded assets and all /api/* routes cleanly', async () => {
    const service = new CatalogService({
      metadataPath: sourcePath,
      cacheDir,
      autoIndex: false,
      useWorker: false,
    });
    try {
      const assets = {
        '/index.html': 'ref:index',
        '/assets/app.js': 'ref:app',
      };
      const handler = createStandaloneFetchHandler({
        service,
        localPdfDir: pdfDir,
        assets,
        readAsset: async (ref) => {
          if (ref === 'ref:index') return '<!doctype html><h1>ok</h1>';
          if (ref === 'ref:app') return 'console.log("ok");';
          return null;
        },
      });

      const rootRes = await handler(new Request('http://127.0.0.1/'));
      expect(rootRes.status).toBe(200);
      expect(rootRes.headers.get('content-type')).toContain('text/html');
      expect(await rootRes.text()).toContain('<h1>ok</h1>');

      const jsRes = await handler(new Request('http://127.0.0.1/assets/app.js'));
      expect(jsRes.status).toBe(200);
      expect(jsRes.headers.get('cache-control')).toContain('immutable');

      const statusRes = await handler(new Request('http://127.0.0.1/api/status'));
      expect(statusRes.status).toBe(200);
      expect(((await statusRes.json()) as { mode: string }).mode).toBe('streaming');

      const papersRes = await handler(
        new Request('http://127.0.0.1/api/papers?page=1&pageSize=10'),
      );
      expect(papersRes.status).toBe(200);
      const papers = (await papersRes.json()) as { items: Array<{ id: string }> };
      expect(papers.items.map((p) => p.id)).toEqual([
        '2612.00001',
        '0704.0001',
      ]);

      const singleRes = await handler(
        new Request('http://127.0.0.1/api/papers/0704.0001'),
      );
      expect(singleRes.status).toBe(200);
      expect(((await singleRes.json()) as { submitter: string }).submitter).toBe('Pavel');

      const pdfStatusRes = await handler(
        new Request('http://127.0.0.1/api/pdf-status/0704.0001?version=v1'),
      );
      expect(pdfStatusRes.status).toBe(200);
      expect(((await pdfStatusRes.json()) as { downloaded: boolean }).downloaded).toBe(false);

      const pdfMissingRes = await handler(
        new Request('http://127.0.0.1/api/pdf/0704.0001?version=v1'),
      );
      expect(pdfMissingRes.status).toBe(404);

      const unknownApiRes = await handler(
        new Request('http://127.0.0.1/api/unknown'),
      );
      expect(unknownApiRes.status).toBe(404);

      const savedPdf = path.join(pdfDir, 'arxiv', 'arxiv', 'pdf', '0704', '0704.0001v1.pdf');
      mkdirSync(path.dirname(savedPdf), { recursive: true });
      writeFileSync(savedPdf, Buffer.from('%PDF-1.5'));

      const downloadedRes = await handler(
        new Request('http://127.0.0.1/api/papers?downloadedOnly=true'),
      );
      expect(downloadedRes.status).toBe(200);
      const downloaded = (await downloadedRes.json()) as {
        total: number;
        items: Array<{ id: string }>;
      };
      expect(downloaded.total).toBe(1);
      expect(downloaded.items.map((p) => p.id)).toEqual(['0704.0001']);
    } finally {
      await service.dispose();
    }
  });

  it('indexes in-process cooperatively when useWorker is false', async () => {
    const service = new CatalogService({
      metadataPath: sourcePath,
      cacheDir,
      autoIndex: true,
      useWorker: false,
    });
    try {
      const deadline = Date.now() + 5000;
      while (service.getStatus().mode !== 'indexed' && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(service.getStatus().mode).toBe('indexed');
      expect(service.getStatus().indexedCount).toBe(2);

      const res = await service.queryPapers({ q: 'diphoton' });
      expect(res.mode).toBe('indexed');
      expect(res.items.map((p) => p.id)).toEqual(['0704.0001']);
    } finally {
      await service.dispose();
    }
  });
});
