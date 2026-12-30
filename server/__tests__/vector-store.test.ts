import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { l2Normalize } from '../embeddings/model-catalog.ts';
import { IncompatibleModelError, VectorStore } from '../embeddings/vector-store.ts';

function unitVec(dims: number, primaryIdx: number): Float32Array {
  const v = new Float32Array(dims);
  v[primaryIdx % dims] = 1;
  return l2Normalize(v);
}

describe('vector-store (model-isolated .codes/.vecs)', () => {
  let tempDir = '';

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'talamasca-vs-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('upserts, deduplicates, filters, deletes, and compacts across catalogues', () => {
    const store = new VectorStore({
      cacheDir: tempDir,
      modelSlug: 'qwen3-embedding-0.6b',
      dims: 16,
      pooling: 'last_token',
    });
    try {
      store.upsertVectors([
        { catalogueId: 'arxiv', itemId: '0704.0001', chunkKey: 'c1', pageNum: 1, vector: unitVec(16, 0) },
        { catalogueId: 'gutenberg', itemId: '1342', chunkKey: 'c2', pageNum: 2, vector: unitVec(16, 1) },
        { catalogueId: 'personal', itemId: 'notes/a.md', chunkKey: 'c3', pageNum: 3, vector: unitVec(16, 0) },
      ]);

      expect(store.getStats().activeVectors).toBe(3);

      const allHits = store.search(unitVec(16, 0), { topK: 5 });
      expect(allHits.length).toBe(3);
      expect(allHits[0].score).toBeGreaterThan(0.99);

      const onlyBooks = store.search(unitVec(16, 1), {
        topK: 5,
        catalogueIds: ['gutenberg'],
      });
      expect(onlyBooks.length).toBe(1);
      expect(onlyBooks[0].canonicalId).toBe('gutenberg:1342');

      // Re-upsert supersedes old slot
      store.upsertVectors([
        { catalogueId: 'arxiv', itemId: '0704.0001', chunkKey: 'c1', pageNum: 4, vector: unitVec(16, 2) },
      ]);
      expect(store.getStats().activeVectors).toBe(3);
      expect(store.getStats().deletedSlots).toBe(1);

      expect(store.markDeleted('personal', 'notes/a.md')).toBe(1);
      const compacted = store.compact();
      expect(compacted.activeCount).toBe(2);
      expect(compacted.reclaimedSlots).toBe(2);
      expect(store.getStats().deletedSlots).toBe(0);
    } finally {
      store.close();
    }
  });

  it('validates probe vector stamp (cosine >= 0.999) and recovers from trailing corrupt bytes', () => {
    const store1 = new VectorStore({
      cacheDir: tempDir,
      modelSlug: 'nomic-embed-text-v1.5',
      dims: 8,
      pooling: 'mean',
    });
    const probe = unitVec(8, 0);
    store1.setProbeVector(probe);
    store1.upsertVectors([
      { catalogueId: 'arxiv', itemId: '1', chunkKey: 'k1', vector: unitVec(8, 3) },
    ]);
    const codesPath = store1.codesPath;
    const vecsPath = store1.vecsPath;
    store1.close();

    // Simulate crash leaving partial trailing bytes
    appendFileSync(codesPath, Buffer.from([0xaa, 0xbb, 0xcc]));
    appendFileSync(vecsPath, Buffer.from([0x01, 0x02, 0x03, 0x04, 0x05]));

    const reopened = new VectorStore({
      cacheDir: tempDir,
      modelSlug: 'nomic-embed-text-v1.5',
      dims: 8,
    });
    try {
      expect(reopened.getStats().codesBytes).toBe(reopened.codeBytes);
      expect(reopened.getStats().vecsBytes).toBe(reopened.vecBytes);
      expect(reopened.validateProbe(probe)).toBe(true);
      expect(() => reopened.validateProbe(unitVec(8, 5))).toThrow(IncompatibleModelError);
    } finally {
      reopened.close();
    }

    // Separate model lives in an isolated directory
    const other = new VectorStore({
      cacheDir: tempDir,
      modelSlug: 'qwen3-embedding-0.6b',
      dims: 8,
    });
    try {
      expect(other.getStats().activeVectors).toBe(0);
      expect(other.dir).not.toBe(reopened.dir);
    } finally {
      other.close();
    }
  });

  it('scores shortlisted vectors positionally from vecs.bin with accurate O(1) stats', () => {
    const dims = 64;
    const seeded = (seed: number) => {
      let s = seed >>> 0;
      const v = new Float32Array(dims);
      for (let i = 0; i < dims; i += 1) {
        s = (s * 1664525 + 1013904223) >>> 0;
        v[i] = (s / 0xffffffff) * 2 - 1;
      }
      return l2Normalize(v);
    };
    const store = new VectorStore({
      cacheDir: tempDir,
      modelSlug: 'qwen3-embedding-0.6b',
      dims,
    });
    try {
      const target = seeded(7777);
      const entries = Array.from({ length: 120 }, (_, i) => ({
        catalogueId: i % 2 === 0 ? 'arxiv' : 'gutenberg',
        itemId: `item-${i}`,
        chunkKey: `k-${i}`,
        pageNum: (i % 5) + 1,
        vector: i === 77 ? target : seeded(i + 1),
      }));
      store.upsertVectors(entries);

      const stats = store.getStats();
      expect(stats.activeVectors).toBe(120);
      expect(stats.codesBytes).toBe(120 * store.codeBytes);
      expect(stats.vecsBytes).toBe(120 * store.vecBytes);

      const hits = store.search(target, { shortlistK: 16, topK: 5 });
      expect(hits[0].itemId).toBe('item-77');
      expect(hits[0].score).toBeGreaterThan(0.999);
    } finally {
      store.close();
    }
  });
});
