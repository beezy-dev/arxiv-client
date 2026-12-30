import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CatalogService } from '../catalog-service.ts';
import { LibraryHub } from '../catalogues/library-hub.ts';
import { handleMcpMessage } from '../mcp-server.ts';
import { createStandaloneFetchHandler } from '../standalone-handler.ts';

describe('library-hub and multi-catalogue API', () => {
  let tempDir = '';
  let notesDir = '';
  let csvPath = '';
  let service: CatalogService;
  let hub: LibraryHub;

  beforeEach(async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'talamasca-hub-'));
    notesDir = path.join(tempDir, 'notes');
    mkdirSync(notesDir, { recursive: true });
    writeFileSync(
      path.join(notesDir, 'quantum-diary.md'),
      '# Quantum Notes\nPersonal thoughts about quantum mystery.',
      'utf8',
    );
    csvPath = path.join(tempDir, 'pg_catalog.csv');
    writeFileSync(
      csvPath,
      [
        'Text#,Type,Issued,Title,Language,Authors,Subjects,LoCC,Bookshelves',
        '42,Text,2000-01-01,"Quantum Tales",en,"Classic Author","Science Fiction",PZ,"Sci-Fi"',
      ].join('\n'),
      'utf8',
    );

    const snapshotPath = path.join(tempDir, 'snapshot.json');
    writeFileSync(
      snapshotPath,
      JSON.stringify({
        id: '0704.0001',
        submitter: 'Author',
        authors: 'A. Physicist',
        title: 'Quantum Diphoton Study',
        comments: null,
        'journal-ref': null,
        doi: null,
        'report-no': null,
        categories: 'quant-ph',
        license: null,
        abstract: 'Quantum study abstract.',
        versions: [{ version: 'v1', created: 'Mon, 2 Apr 2007 19:18:42 GMT' }],
        update_date: '2007-04-02',
      }) + '\n',
      'utf8',
    );

    service = new CatalogService({
      metadataPath: snapshotPath,
      cacheDir: path.join(tempDir, 'cache'),
      autoIndex: false,
      useWorker: false,
    });
    hub = new LibraryHub({
      service,
      gutenbergCsvPath: csvPath,
      personalDirs: [notesDir],
    });
    await hub.personal.scanSources();
  });

  afterEach(async () => {
    hub.dispose();
    await service.dispose();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('searches across all 3 catalogues and honors source:/-source:/format: qualifiers', async () => {
    const all = await hub.queryItems({ q: 'quantum', pageSize: 10 });
    expect(all.items.map((i) => i.catalogueId).sort()).toEqual([
      'arxiv',
      'gutenberg',
      'personal',
    ]);

    const onlyBooks = await hub.queryItems({ q: 'source:gutenberg quantum' });
    expect(onlyBooks.items.length).toBe(1);
    expect(onlyBooks.items[0].canonicalId).toBe('gutenberg:42');

    const noArxiv = await hub.queryItems({ q: '-source:arxiv format:md quantum' });
    expect(noArxiv.items.length).toBe(1);
    expect(noArxiv.items[0].catalogueId).toBe('personal');
  });

  it('exposes /api/catalogues, /api/items, /api/personal/sources, and /api/gutenberg/sync', async () => {
    const handler = createStandaloneFetchHandler({
      service,
      hub,
      localPdfDir: service.localPdfDir,
      assets: {},
      readAsset: async () => null,
    });

    const catRes = await handler(new Request('http://127.0.0.1/api/catalogues'));
    expect(catRes.status).toBe(200);
    const catBody = (await catRes.json()) as { catalogues: Array<{ id: string }> };
    expect(catBody.catalogues.map((c) => c.id)).toEqual(['arxiv', 'gutenberg', 'personal']);

    const itemsRes = await handler(new Request('http://127.0.0.1/api/items?q=quantum'));
    expect(itemsRes.status).toBe(200);
    const itemsBody = (await itemsRes.json()) as { items: Array<{ canonicalId: string; id: string; catalogueId: string }> };
    expect(itemsBody.items.length).toBe(3);

    const personalItem = itemsBody.items.find((i) => i.catalogueId === 'personal')!;
    const contentRes = await handler(
      new Request(`http://127.0.0.1/api/items/personal/${encodeURIComponent(personalItem.id)}/content`),
    );
    expect(contentRes.status).toBe(200);
    const contentBody = (await contentRes.json()) as { pages: Array<{ markdown: string }> };
    expect(contentBody.pages[0].markdown).toContain('quantum mystery');

    const syncRes = await handler(
      new Request('http://127.0.0.1/api/gutenberg/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ localCsvPath: csvPath }),
      }),
    );
    expect(syncRes.status).toBe(200);
    const syncBody = (await syncRes.json()) as { imported: number };
    expect(syncBody.imported).toBe(1);

    // Invalid JSON on POST /api/personal/sources returns 400
    const badJsonRes = await handler(
      new Request('http://127.0.0.1/api/personal/sources', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{not-json',
      }),
    );
    expect(badJsonRes.status).toBe(400);

    // Missing directory returns 400
    const missingDirRes = await handler(
      new Request('http://127.0.0.1/api/personal/sources', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: path.join(tempDir, 'does-not-exist') }),
      }),
    );
    expect(missingDirRes.status).toBe(400);
  });

  it('interleaves search results round-robin and supports get_item / read_item_section tools', async () => {
    // Add 3 more Gutenberg books matching "quantum" so one source has multiple hits
    writeFileSync(
      csvPath,
      [
        'Text#,Type,Issued,Title,Language,Authors,Subjects,LoCC,Bookshelves',
        '42,Text,2000-01-01,"Quantum Tales One",en,"Classic Author","Science Fiction",PZ,"Sci-Fi"',
        '43,Text,2000-01-02,"Quantum Tales Two",en,"Classic Author","Science Fiction",PZ,"Sci-Fi"',
        '44,Text,2000-01-03,"Quantum Tales Three",en,"Classic Author","Science Fiction",PZ,"Sci-Fi"',
      ].join('\n'),
      'utf8',
    );
    hub.gutenberg.importCatalogCsvFile(csvPath);

    const page1 = await hub.queryItems({ q: 'quantum', sort: 'relevance', page: 1, pageSize: 3 });
    expect(page1.items.length).toBe(3);
    // Round-robin puts one hit from each of the 3 catalogues on page 1
    expect(new Set(page1.items.map((i) => i.catalogueId)).size).toBe(3);

    const page2 = await hub.queryItems({ q: 'quantum', sort: 'relevance', page: 2, pageSize: 3 });
    expect(page2.items.length).toBe(2);
    expect(page2.items.every((i) => i.catalogueId === 'gutenberg')).toBe(true);

    const ctx = { service, hub, localPdfDir: service.localPdfDir };
    const itemResp = await handleMcpMessage(
      {
        jsonrpc: '2.0',
        id: 'item-1',
        method: 'tools/call',
        params: { name: 'get_item', arguments: { catalogue: 'gutenberg', id: '42' } },
      },
      ctx,
    );
    expect((itemResp?.result as { isError: boolean }).isError).toBe(false);
    expect((itemResp?.result as { content: Array<{ text: string }> }).content[0].text).toContain('Quantum Tales One');

    const personalItem = (await hub.personal.queryItems({})).items[0];
    const sectionResp = await handleMcpMessage(
      {
        jsonrpc: '2.0',
        id: 'sec-1',
        method: 'tools/call',
        params: {
          name: 'read_item_section',
          arguments: { catalogue: 'personal', id: personalItem.id, section: 1 },
        },
      },
      ctx,
    );
    expect((sectionResp?.result as { isError: boolean }).isError).toBe(false);
    expect((sectionResp?.result as { content: Array<{ text: string }> }).content[0].text).toContain('quantum mystery');
  });
});
