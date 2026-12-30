import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CatalogService } from '../catalog-service.ts';
import { LibraryHub } from '../catalogues/library-hub.ts';
import type { EmbeddingBackend } from '../embeddings/backend.ts';
import { fuseReciprocalRank } from '../embeddings/hybrid-ranker.ts';
import { l2Normalize } from '../embeddings/model-catalog.ts';
import { SemanticService } from '../embeddings/semantic-service.ts';
import { createStandaloneFetchHandler } from '../standalone-handler.ts';

function deterministicEmbed(text: string, dims: number): Float32Array {
  const lower = text.toLowerCase();
  const vec = new Float32Array(dims);
  // Map topic keywords onto distinct orthogonal axes
  if (lower.includes('gravity') || lower.includes('spacetime') || lower.includes('relativity')) {
    vec[0] += 1;
  }
  if (lower.includes('mystery') || lower.includes('occult') || lower.includes('talamasca') || lower.includes('archive')) {
    vec[1] += 1;
  }
  if (lower.includes('detective') || lower.includes('sherlock')) {
    vec[2] += 1;
  }
  // Small fallback component so non-matching strings still produce unit vectors
  vec[dims - 1] += 0.05;
  return l2Normalize(vec);
}

function makeMockBackendFactory(onEmbed?: (texts: string[], kind: 'query' | 'document') => void) {
  return ({ spec, dims }: { spec: { slug: string; pooling: 'mean' | 'last_token' | 'cls' }; dims: number }): EmbeddingBackend => ({
    id: 'onnx',
    device: 'cpu',
    model: spec as EmbeddingBackend['model'],
    dims,
    async load() {},
    async embedBatch(texts, kind) {
      onEmbed?.(texts, kind);
      return texts.map((t) => deterministicEmbed(t, dims));
    },
    async unload() {},
  });
}

describe('hybrid-ranker and SemanticService end-to-end', () => {
  let tempDir = '';
  let service: CatalogService;
  let hub: LibraryHub;

  beforeEach(async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'talamasca-sem-'));
    const cacheDir = path.join(tempDir, 'cache');
    const notesDir = path.join(tempDir, 'notes');
    mkdirSync(notesDir, { recursive: true });
    writeFileSync(
      path.join(notesDir, 'vault.md'),
      '# Talamasca Archive\nClassified occult mystery dossier.',
      'utf8',
    );
    const csvPath = path.join(tempDir, 'pg_catalog.csv');
    writeFileSync(
      csvPath,
      [
        'Text#,Type,Issued,Title,Language,Authors,Subjects,LoCC,Bookshelves',
        '1661,Text,1999-03-01,"Sherlock Holmes",en,"Conan Doyle","Detective stories",PR,"Detective"',
      ].join('\n'),
      'utf8',
    );
    const snapshotPath = path.join(tempDir, 'snapshot.json');
    writeFileSync(
      snapshotPath,
      JSON.stringify({
        id: '0704.0001',
        submitter: 'Author',
        authors: 'A. Einstein',
        title: 'Curved Spacetime Dynamics',
        comments: null,
        'journal-ref': null,
        doi: null,
        'report-no': null,
        categories: 'gr-qc',
        license: null,
        abstract: 'Geometric equations of general relativity and curved spacetime.',
        versions: [{ version: 'v1', created: 'Mon, 2 Apr 2007 19:18:42 GMT' }],
        update_date: '2007-04-02',
      }) + '\n',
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
      backendFactory: makeMockBackendFactory(),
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

  it('fuses keyword and semantic rankings via RRF', () => {
    const fused = fuseReciprocalRank({
      keywordCanonicalIds: ['arxiv:a', 'arxiv:b'],
      semanticHits: [
        { catalogueId: 'arxiv', itemId: 'b', canonicalId: 'arxiv:b', chunkKey: 'k1', pageNum: 3, score: 0.95, hamming: 2 },
        { catalogueId: 'personal', itemId: 'c', canonicalId: 'personal:c', chunkKey: 'k2', pageNum: 1, score: 0.9, hamming: 4 },
      ],
    });
    expect(fused[0].canonicalId).toBe('arxiv:b');
    expect(fused[0].bestPageNum).toBe(3);
  });

  it('falls back gracefully to keyword before indexing, then supports semantic & hybrid cross-catalogue search', async () => {
    // Before indexing: graceful fallback
    const fallback = await hub.queryItems({ q: 'gravity', searchMode: 'hybrid' });
    expect(fallback.searchModeUsed).toBe('keyword');
    expect(fallback.semanticFallbackReason).toBeTruthy();

    // Tier 1 indexes Personal passage chunks
    hub.semantic.startIndexing({ tier: 'downloaded' });
    await hub.semantic.waitForIndexing();
    expect(hub.semantic.getStatus().activeVectorStats?.activeVectors).toBeGreaterThanOrEqual(1);

    // Tier 2 indexes metadata across all catalogues
    hub.semantic.startIndexing({ tier: 'slice', maxItems: 20 });
    await hub.semantic.waitForIndexing();

    // Semantic search for "gravity" matches "Curved Spacetime Dynamics" despite keyword mismatch!
    const semHits = await hub.queryItems({ q: 'gravity', searchMode: 'semantic' });
    expect(semHits.searchModeUsed).toBe('semantic');
    expect(semHits.items[0].canonicalId).toBe('arxiv:0704.0001');

    // Hybrid search combines both signals
    const hybHits = await hub.queryItems({ q: 'detective', searchMode: 'hybrid' });
    expect(hybHits.searchModeUsed).toBe('hybrid');
    expect(hybHits.items[0].canonicalId).toBe('gutenberg:1661');

    // Switching active model preserves previous model's vector store
    const prevVectors = hub.semantic.getStatus().activeVectorStats?.activeVectors ?? 0;
    hub.semantic.updateSettings({ activeModelSlug: 'nomic-embed-text-v1.5' });
    expect(hub.semantic.getStatus().activeVectorStats).toBeNull();
    hub.semantic.updateSettings({ activeModelSlug: 'qwen3-embedding-0.6b' });
    expect(hub.semantic.getStatus().activeVectorStats?.activeVectors).toBe(prevVectors);
  });

  it('exposes /api/semantic/* endpoints and enforces CC-BY-NC-4.0 licence gate', async () => {
    const handler = createStandaloneFetchHandler({
      service,
      hub,
      localPdfDir: service.localPdfDir,
      assets: {},
      readAsset: async () => null,
    });

    const statusRes = await handler(new Request('http://127.0.0.1/api/semantic/status'));
    expect(statusRes.status).toBe(200);

    const modelsRes = await handler(new Request('http://127.0.0.1/api/semantic/models'));
    expect(modelsRes.status).toBe(200);
    const modelsBody = (await modelsRes.json()) as { models: Array<{ slug: string }> };
    expect(modelsBody.models.map((m) => m.slug)).toContain('qwen3-embedding-0.6b');
    expect(modelsBody.models.map((m) => m.slug)).toContain('nomic-embed-text-v1.5');
    expect(modelsBody.models.map((m) => m.slug)).toContain('jina-embeddings-v3');

    const blockedJina = await handler(
      new Request('http://127.0.0.1/api/semantic/models/jina-embeddings-v3/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ acceptNonCommercialLicense: false }),
      }),
    );
    expect(blockedJina.status).toBe(400);

    const unknownRes = await handler(
      new Request('http://127.0.0.1/api/semantic/models/does-not-exist/download', {
        method: 'POST',
      }),
    );
    expect(unknownRes.status).toBe(404);

    // Invalid preferredBackend / activeDims return 400
    const badBackend = await handler(
      new Request('http://127.0.0.1/api/semantic/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preferredBackend: 'quantum-chip' }),
      }),
    );
    expect(badBackend.status).toBe(400);

    const badDims = await handler(
      new Request('http://127.0.0.1/api/semantic/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ activeDims: 999 }),
      }),
    );
    expect(badDims.status).toBe(400);

    // Non-blocking download endpoint returns 202 and cancel returns 200
    const cancelRes = await handler(
      new Request('http://127.0.0.1/api/semantic/models/nomic-embed-text-v1.5/cancel', {
        method: 'POST',
      }),
    );
    expect(cancelRes.status).toBe(200);
  });

  it('caches probe validation across searches and enforces full metadata filters in semantic mode', async () => {
    let probeCalls = 0;
    const cacheDir = path.join(tempDir, 'cache-probe');
    const localService = new CatalogService({
      metadataPath: path.join(tempDir, 'snapshot.json'),
      cacheDir,
      autoIndex: false,
      useWorker: false,
    });
    const semantic = new SemanticService({
      cacheDir,
      passageStore: localService.passageStore,
      backendFactory: makeMockBackendFactory((texts) => {
        if (texts[0]?.includes('embedding space probe')) probeCalls += 1;
      }),
    });
    const localHub = new LibraryHub({ service: localService, semanticService: semantic });
    try {
      localHub.semantic.startIndexing({ tier: 'slice', maxItems: 10 });
      await localHub.semantic.waitForIndexing();
      expect(probeCalls).toBe(1);

      // Two consecutive semantic searches must NOT re-embed the probe
      const s1 = await localHub.queryItems({ q: 'gravity', searchMode: 'semantic' });
      const s2 = await localHub.queryItems({ q: 'gravity', searchMode: 'semantic' });
      expect(s1.items.length).toBe(1);
      expect(s2.items.length).toBe(1);
      expect(probeCalls).toBe(1);

      // Filter parity in semantic mode
      expect((await localHub.queryItems({ q: 'gravity', searchMode: 'semantic', author: 'Einstein' })).items.length).toBe(1);
      expect((await localHub.queryItems({ q: 'gravity', searchMode: 'semantic', author: 'Nobody' })).items.length).toBe(0);
      expect((await localHub.queryItems({ q: 'gravity', searchMode: 'semantic', title: 'Spacetime' })).items.length).toBe(1);
      expect((await localHub.queryItems({ q: 'gravity', searchMode: 'semantic', yearMonth: '2007-04' })).items.length).toBe(1);
      expect((await localHub.queryItems({ q: 'gravity', searchMode: 'semantic', yearMonth: '2020-01' })).items.length).toBe(0);
      expect((await localHub.queryItems({ q: 'gravity', searchMode: 'semantic', hasDoi: true })).items.length).toBe(0);
      expect((await localHub.queryItems({ q: 'gravity', searchMode: 'semantic', noDoi: true })).items.length).toBe(1);
      expect((await localHub.queryItems({ q: 'gravity -cat:gr-qc', searchMode: 'semantic' })).items.length).toBe(0);
    } finally {
      await localHub.disposeAsync();
      await localService.dispose();
    }
  });
});
