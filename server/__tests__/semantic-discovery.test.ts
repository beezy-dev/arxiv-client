import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CatalogService } from '../catalog-service.ts';
import { LibraryHub } from '../catalogues/library-hub.ts';
import { findAgentTool } from '../agent-tools.ts';
import type { EmbeddingBackend } from '../embeddings/backend.ts';
import { l2Normalize } from '../embeddings/model-catalog.ts';
import { SemanticService } from '../embeddings/semantic-service.ts';
import { VectorStore } from '../embeddings/vector-store.ts';
import { handleMcpMessage } from '../mcp-server.ts';
import { createStandaloneFetchHandler } from '../standalone-handler.ts';

function topicVector(text: string, dims: number, modelSalt = 0): Float32Array {
  const lower = text.toLowerCase();
  const v = new Float32Array(dims);
  if (lower.includes('gravity') || lower.includes('spacetime') || lower.includes('quantum') || lower.includes('relativity')) {
    v[0] += 1;
    v[1] += 0.3 + modelSalt * 0.05;
  }
  if (lower.includes('mystery') || lower.includes('occult') || lower.includes('gothic') || lower.includes('talamasca')) {
    v[2] += 1;
    v[3] += 0.25;
  }
  if (lower.includes('physics') || lower.includes('universe')) {
    v[0] += 0.85;
  }
  v[dims - 1] += 0.05;
  return l2Normalize(v);
}

describe('Phase 5 semantic discovery (Find Similar, Map, Compare)', () => {
  let tempDir = '';
  let cacheDir = '';
  let service: CatalogService;
  let hub: LibraryHub;
  let embedCalls = 0;

  beforeEach(async () => {
    embedCalls = 0;
    tempDir = mkdtempSync(path.join(tmpdir(), 'talamasca-p5-'));
    cacheDir = path.join(tempDir, 'cache');
    const notesDir = path.join(tempDir, 'notes');
    mkdirSync(notesDir, { recursive: true });
    writeFileSync(
      path.join(notesDir, 'gravity-note.md'),
      '# Personal Gravity Note\nSpacetime curvature and quantum gravity intuition.',
      'utf8',
    );
    writeFileSync(
      path.join(notesDir, 'occult-note.md'),
      '# Talamasca Dossier\nOccult mystery case file in the gothic vault.',
      'utf8',
    );

    const csvPath = path.join(tempDir, 'pg_catalog.csv');
    writeFileSync(
      csvPath,
      [
        'Text#,Type,Issued,Title,Language,Authors,Subjects,LoCC,Bookshelves',
        '1342,Text,1998-06-01,"Gothic Mystery Chronicle",en,"A. Author","Occult mystery stories",PR,"Mystery"',
        '84,Text,1999-01-01,"Physics of the Universe",en,"B. Scientist","Relativity and quantum gravity",QC,"Science"',
      ].join('\n'),
      'utf8',
    );

    const snapshotPath = path.join(tempDir, 'snapshot.json');
    writeFileSync(
      snapshotPath,
      [
        {
          id: '0704.0001',
          submitter: 'A',
          authors: 'A. Einstein',
          title: 'General Relativity and Spacetime',
          comments: null,
          'journal-ref': null,
          doi: null,
          'report-no': null,
          categories: 'gr-qc',
          license: null,
          abstract: 'Quantum gravity and spacetime curvature.',
          versions: [{ version: 'v1', created: 'Mon, 2 Apr 2007 19:18:42 GMT' }],
          update_date: '2007-04-02',
        },
        {
          id: 'gr-qc/9801108',
          submitter: 'B',
          authors: 'B. Hawking',
          title: 'Quantum Universe Horizons',
          comments: null,
          'journal-ref': null,
          doi: null,
          'report-no': null,
          categories: 'gr-qc',
          license: null,
          abstract: 'Relativity horizons across spacetime.',
          versions: [{ version: 'v1', created: 'Thu, 1 Jan 1998 12:00:00 GMT' }],
          update_date: '1998-01-01',
        },
      ]
        .map((p) => JSON.stringify(p))
        .join('\n') + '\n',
      'utf8',
    );

    service = new CatalogService({
      metadataPath: snapshotPath,
      cacheDir,
      autoIndex: false,
      useWorker: false,
    });

    const semantic = new SemanticService({
      cacheDir,
      passageStore: service.passageStore,
      backendFactory: ({ spec, dims }): EmbeddingBackend => ({
        id: 'onnx',
        device: 'cpu',
        model: spec,
        dims,
        async load() {},
        async embedBatch(texts) {
          embedCalls += 1;
          const salt = spec.slug.includes('nomic') ? 1 : 0;
          return texts.map((t) => topicVector(t, dims, salt));
        },
        async unload() {},
      }),
    });

    hub = new LibraryHub({
      service,
      gutenbergCsvPath: csvPath,
      personalDirs: [notesDir],
      semanticService: semantic,
    });
    await hub.personal.scanSources();
  });

  afterEach(async () => {
    await hub.disposeAsync();
    await service.dispose();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('averages multi-chunk item vectors and stratifies map samples across catalogues', () => {
    const store = new VectorStore({
      cacheDir,
      modelSlug: 'qwen3-embedding-0.6b',
      dims: 8,
    });
    try {
      store.upsertVectors([
        { catalogueId: 'arxiv', itemId: 'p1', chunkKey: 'c1', vector: l2Normalize(Float32Array.from([1, 0, 0, 0, 0, 0, 0, 0])) },
        { catalogueId: 'arxiv', itemId: 'p1', chunkKey: 'c2', vector: l2Normalize(Float32Array.from([0, 1, 0, 0, 0, 0, 0, 0])) },
        { catalogueId: 'arxiv', itemId: 'p2', chunkKey: 'c3', vector: l2Normalize(Float32Array.from([0, 0, 1, 0, 0, 0, 0, 0])) },
        { catalogueId: 'gutenberg', itemId: 'b1', chunkKey: 'c4', vector: l2Normalize(Float32Array.from([0, 0, 0, 1, 0, 0, 0, 0])) },
        { catalogueId: 'personal', itemId: 'n1', chunkKey: 'c5', vector: l2Normalize(Float32Array.from([0, 0, 0, 0, 1, 0, 0, 0])) },
      ]);

      const avg = store.getItemVector('arxiv', 'p1')!;
      expect(avg.slotCount).toBe(2);
      expect(Math.abs(avg.vector[0] - Math.SQRT1_2)).toBeLessThan(0.01);
      expect(Math.abs(avg.vector[1] - Math.SQRT1_2)).toBeLessThan(0.01);

      const sampled = store.sampleItemVectors({ limit: 3 });
      expect(sampled.totalIndexedItems).toBe(4);
      expect(new Set(sampled.samples.map((s) => s.catalogueId)).size).toBe(3);
    } finally {
      store.close();
    }
  });

  it('runs Find Similar with zero model re-embedding, serves map & compare APIs, and supports similar_items MCP alias', async () => {
    // Index with Qwen3 (default)
    hub.semantic.startIndexing({ tier: 'slice', maxItems: 50 });
    await hub.semantic.waitForIndexing();

    // Index with Nomic as second model
    hub.semantic.updateSettings({ activeModelSlug: 'nomic-embed-text-v1.5' });
    hub.semantic.startIndexing({ tier: 'slice', maxItems: 50 });
    await hub.semantic.waitForIndexing();

    // Switch back to Qwen3 and snapshot embedCalls
    hub.semantic.updateSettings({ activeModelSlug: 'qwen3-embedding-0.6b' });
    const callsBeforeSimilar = embedCalls;

    const handler = createStandaloneFetchHandler({
      service,
      hub,
      localPdfDir: service.localPdfDir,
      assets: {},
      readAsset: async () => null,
    });

    // Zero re-embedding on GET /api/items/arxiv/0704.0001/similar
    const simRes = await handler(
      new Request('http://127.0.0.1/api/items/arxiv/0704.0001/similar?limit=5'),
    );
    expect(simRes.status).toBe(200);
    const simBody = (await simRes.json()) as {
      items: Array<{ item: { canonicalId: string }; score: number }>;
    };
    expect(simBody.items.length).toBeGreaterThanOrEqual(2);
    expect(simBody.items.some((h) => h.item.canonicalId === 'arxiv:0704.0001')).toBe(false);
    expect(embedCalls).toBe(callsBeforeSimilar);

    // Legacy arXiv ID with '/' works on GET /api/papers/:id/similar
    const legacySim = await handler(
      new Request('http://127.0.0.1/api/papers/gr-qc%2F9801108/similar?limit=3'),
    );
    expect(legacySim.status).toBe(200);
    expect(embedCalls).toBe(callsBeforeSimilar);

    // POST /api/semantic/map with facet filter
    const mapRes = await handler(
      new Request('http://127.0.0.1/api/semantic/map', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ limit: 100 }),
      }),
    );
    expect(mapRes.status).toBe(200);
    const mapBody = (await mapRes.json()) as {
      points: Array<{ catalogueId: string; vector: number[] }>;
    };
    expect(mapBody.points.length).toBeGreaterThanOrEqual(4);
    expect(new Set(mapBody.points.map((p) => p.catalogueId))).toEqual(
      new Set(['arxiv', 'gutenberg', 'personal']),
    );

    const mapFiltered = await handler(
      new Request('http://127.0.0.1/api/semantic/map', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ facet: 'gr-qc' }),
      }),
    );
    const mapFilteredBody = (await mapFiltered.json()) as {
      points: Array<{ catalogueId: string }>;
    };
    expect(mapFilteredBody.points.every((p) => p.catalogueId === 'arxiv')).toBe(true);

    // POST /api/semantic/compare (400 on empty query, 200 on valid query)
    const badCmp = await handler(
      new Request('http://127.0.0.1/api/semantic/compare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: '   ' }),
      }),
    );
    expect(badCmp.status).toBe(400);

    const cmpRes = await handler(
      new Request('http://127.0.0.1/api/semantic/compare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: 'quantum gravity', limit: 5 }),
      }),
    );
    expect(cmpRes.status).toBe(200);
    const cmpBody = (await cmpRes.json()) as {
      columns: Array<{ modelSlug: string; items: unknown[] }>;
      overlapCanonicalIds: string[];
    };
    expect(cmpBody.columns.length).toBe(2);
    expect(cmpBody.overlapCanonicalIds.length).toBeGreaterThanOrEqual(1);

    // MCP similar_items and similar_papers alias
    expect(findAgentTool('similar_papers')?.name).toBe('similar_items');
    const mcpRes = await handleMcpMessage(
      {
        jsonrpc: '2.0',
        id: 'sim-1',
        method: 'tools/call',
        params: {
          name: 'similar_items',
          arguments: { id: '0704.0001', catalogue: 'arxiv', limit: 3 },
        },
      },
      { service, hub, localPdfDir: service.localPdfDir },
    );
    expect((mcpRes?.result as { isError: boolean }).isError).toBe(false);
    expect((mcpRes?.result as { content: Array<{ text: string }> }).content[0].text).toContain('%');
  });
});
