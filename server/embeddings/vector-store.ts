import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import type { CatalogueId } from '../types.ts';
import { toCanonicalId } from '../chunker.ts';
import {
  openSqliteDatabase,
  type SqliteDatabaseLike,
} from '../sqlite-core.mjs';
import {
  codeByteLength,
  dotProductFloat32WithFp16,
  encodeFp16Vector,
  float16ToFloat32,
  hammingShortlist,
  quantizeVectorToBits,
} from './binary-scan.ts';
import {
  cosineSimilarity,
  l2Normalize,
  makeVectorStoreSlug,
  type PoolingMode,
} from './model-catalog.ts';

export const VECTOR_SCHEMA_VERSION = 1;
export const DEFAULT_PROBE_TEXT = 'Talamasca embedding space probe v1.';

export class IncompatibleModelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IncompatibleModelError';
  }
}

export interface VectorStoreManifest {
  schemaVersion: number;
  modelSlug: string;
  dims: number;
  pooling: PoolingMode;
  queryPrefix: string;
  documentPrefix: string;
  probeText: string;
  probeVector: number[];
  updatedAt: string;
}

export interface VectorEntryInput {
  catalogueId: CatalogueId;
  itemId: string;
  chunkKey: string;
  pageNum?: number;
  vector: Float32Array;
}

export interface VectorSearchHit {
  catalogueId: CatalogueId;
  itemId: string;
  canonicalId: string;
  chunkKey: string;
  pageNum: number;
  score: number;
  hamming: number;
}

export interface VectorStoreStats {
  storeSlug: string;
  modelSlug: string;
  dims: number;
  totalSlots: number;
  activeVectors: number;
  deletedSlots: number;
  codesBytes: number;
  vecsBytes: number;
  hasProbe: boolean;
}

/**
 * Model-isolated flat binary vector store ("No Vector DB"):
 * - `manifest.json`: model metadata + probe vector stamp (`cosine >= 0.999`)
 * - `codes.bin`: 1-bit binary quantized codes (`ceil(dims/8)` bytes/slot)
 * - `vecs.bin`: exact fp16 vectors (`dims * 2` bytes/slot)
 * - `slots.sqlite`: canonical `(catalogue_id, item_id, chunk_key) <-> slot` map
 */
export class VectorStore {
  readonly dir: string;
  readonly storeSlug: string;
  readonly modelSlug: string;
  readonly dims: number;
  readonly codeBytes: number;
  readonly vecBytes: number;
  readonly manifestPath: string;
  readonly codesPath: string;
  readonly vecsPath: string;
  readonly slotsDbPath: string;
  private readonly db: SqliteDatabaseLike;
  private manifest: VectorStoreManifest | null = null;

  constructor(options: {
    cacheDir: string;
    modelSlug: string;
    dims: number;
    pooling?: PoolingMode;
    queryPrefix?: string;
    documentPrefix?: string;
  }) {
    this.modelSlug = options.modelSlug;
    this.dims = Math.max(1, Math.floor(options.dims));
    this.storeSlug = makeVectorStoreSlug(this.modelSlug, this.dims);
    this.codeBytes = codeByteLength(this.dims);
    this.vecBytes = this.dims * 2;
    this.dir = path.join(options.cacheDir, 'vectors', this.storeSlug);
    this.manifestPath = path.join(this.dir, 'manifest.json');
    this.codesPath = path.join(this.dir, 'codes.bin');
    this.vecsPath = path.join(this.dir, 'vecs.bin');
    this.slotsDbPath = path.join(this.dir, 'slots.sqlite');

    mkdirSync(this.dir, { recursive: true });
    if (!existsSync(this.codesPath)) writeFileSync(this.codesPath, Buffer.alloc(0));
    if (!existsSync(this.vecsPath)) writeFileSync(this.vecsPath, Buffer.alloc(0));

    this.db = openSqliteDatabase(this.slotsDbPath, { readOnly: false });
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS vector_slots (
        slot INTEGER PRIMARY KEY,
        catalogue_id TEXT NOT NULL,
        item_id TEXT NOT NULL,
        chunk_key TEXT NOT NULL,
        page_num INTEGER NOT NULL DEFAULT 1,
        deleted INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_vslots_lookup
        ON vector_slots(catalogue_id, item_id, chunk_key);
      CREATE INDEX IF NOT EXISTS idx_vslots_active
        ON vector_slots(deleted, catalogue_id);
    `);

    this.manifest = this.loadManifest();
    this.recoverFromCrash();

    if (!this.manifest && options.pooling) {
      this.manifest = {
        schemaVersion: VECTOR_SCHEMA_VERSION,
        modelSlug: this.modelSlug,
        dims: this.dims,
        pooling: options.pooling,
        queryPrefix: options.queryPrefix ?? '',
        documentPrefix: options.documentPrefix ?? '',
        probeText: DEFAULT_PROBE_TEXT,
        probeVector: [],
        updatedAt: new Date().toISOString(),
      };
    }
  }

  private loadManifest(): VectorStoreManifest | null {
    if (!existsSync(this.manifestPath)) return null;
    try {
      const parsed = JSON.parse(
        readFileSync(this.manifestPath, 'utf8'),
      ) as VectorStoreManifest;
      if (parsed && parsed.modelSlug === this.modelSlug && parsed.dims === this.dims) {
        return parsed;
      }
      return null;
    } catch {
      return null;
    }
  }

  private saveManifest(manifest: VectorStoreManifest): void {
    const tmp = `${this.manifestPath}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(tmp, JSON.stringify(manifest, null, 2), 'utf8');
    renameSync(tmp, this.manifestPath);
    this.manifest = manifest;
  }

  /**
   * Silent automatic crash recovery: aligns `.codes`/`.vecs` byte lengths with
   * committed rows in `slots.sqlite`.
   */
  private recoverFromCrash(): void {
    const maxRow = this.db
      .prepare('SELECT COALESCE(MAX(slot), -1) AS max_slot FROM vector_slots')
      .get() as { max_slot: number | bigint };
    const committedSlots = Number(maxRow.max_slot) + 1;

    const codesSize = existsSync(this.codesPath) ? statSync(this.codesPath).size : 0;
    const vecsSize = existsSync(this.vecsPath) ? statSync(this.vecsPath).size : 0;
    const fileCodesSlots = Math.floor(codesSize / this.codeBytes);
    const fileVecsSlots = Math.floor(vecsSize / this.vecBytes);

    const expectedCodesBytes = committedSlots * this.codeBytes;
    const expectedVecsBytes = committedSlots * this.vecBytes;

    if (codesSize > expectedCodesBytes) {
      truncateSync(this.codesPath, expectedCodesBytes);
    }
    if (vecsSize > expectedVecsBytes) {
      truncateSync(this.vecsPath, expectedVecsBytes);
    }

    const validFileSlots = Math.min(fileCodesSlots, fileVecsSlots);
    if (committedSlots > validFileSlots) {
      this.db
        .prepare('UPDATE vector_slots SET deleted = 1 WHERE slot >= ? AND deleted = 0')
        .run(validFileSlots);
    }
  }

  getManifest(): VectorStoreManifest | null {
    return this.manifest ? { ...this.manifest } : null;
  }

  setProbeVector(
    probeVector: Float32Array,
    meta?: { pooling: PoolingMode; queryPrefix: string; documentPrefix: string },
  ): void {
    const next: VectorStoreManifest = {
      schemaVersion: VECTOR_SCHEMA_VERSION,
      modelSlug: this.modelSlug,
      dims: this.dims,
      pooling: meta?.pooling ?? this.manifest?.pooling ?? 'mean',
      queryPrefix: meta?.queryPrefix ?? this.manifest?.queryPrefix ?? '',
      documentPrefix: meta?.documentPrefix ?? this.manifest?.documentPrefix ?? '',
      probeText: DEFAULT_PROBE_TEXT,
      probeVector: Array.from(probeVector),
      updatedAt: new Date().toISOString(),
    };
    this.saveManifest(next);
  }

  /**
   * Validates embedding space compatibility using a probe vector cosine stamp (`>= 0.999`).
   */
  validateProbe(probeVector: Float32Array, threshold = 0.999): boolean {
    if (!this.manifest || this.manifest.probeVector.length === 0) {
      return true;
    }
    if (probeVector.length !== this.dims) {
      throw new IncompatibleModelError(
        `Vector dimension mismatch for '${this.storeSlug}': expected ${this.dims}, got ${probeVector.length}.`,
      );
    }
    const stored = Float32Array.from(this.manifest.probeVector);
    const cos = cosineSimilarity(stored, probeVector);
    if (cos < threshold) {
      throw new IncompatibleModelError(
        `Incompatible embedding model for '${this.storeSlug}' (probe cosine ${cos.toFixed(5)} < ${threshold}).`,
      );
    }
    return true;
  }

  hasKey(catalogueId: CatalogueId, itemId: string, chunkKey: string): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 AS ok FROM vector_slots
         WHERE catalogue_id = ? AND item_id = ? AND chunk_key = ? AND deleted = 0
         LIMIT 1`,
      )
      .get(catalogueId, itemId, chunkKey);
    return Boolean(row);
  }

  private beginImmediateWithRetry(): void {
    const maxRetries = 5;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      try {
        this.db.exec('BEGIN IMMEDIATE');
        return;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const isLock = /SQLITE_BUSY|database is locked|SQLITE_LOCKED/i.test(msg);
        if (!isLock || attempt === maxRetries) throw err;
        const until = Date.now() + 20 * (attempt + 1);
        while (Date.now() < until) {
          // short synchronous spin backoff between SQLITE_BUSY retries
        }
      }
    }
  }

  upsertVectors(entries: VectorEntryInput[]): number {
    if (entries.length === 0) return 0;

    for (const e of entries) {
      if (e.vector.length !== this.dims) {
        throw new Error(
          `Vector dimension mismatch: expected ${this.dims}, got ${e.vector.length}.`,
        );
      }
    }

    const codesChunk = Buffer.allocUnsafe(entries.length * this.codeBytes);
    const vecsChunk = Buffer.allocUnsafe(entries.length * this.vecBytes);

    for (let i = 0; i < entries.length; i += 1) {
      const qBits = quantizeVectorToBits(entries[i].vector);
      codesChunk.set(qBits, i * this.codeBytes);

      const fp16 = encodeFp16Vector(entries[i].vector);
      const fp16Bytes = new Uint8Array(fp16.buffer, fp16.byteOffset, fp16.byteLength);
      vecsChunk.set(fp16Bytes, i * this.vecBytes);
    }

    const nowIso = new Date().toISOString();
    const markSuperseded = this.db.prepare(
      `UPDATE vector_slots SET deleted = 1, updated_at = ?
       WHERE catalogue_id = ? AND item_id = ? AND chunk_key = ? AND deleted = 0`,
    );
    const insertSlot = this.db.prepare(
      `INSERT INTO vector_slots (
         slot, catalogue_id, item_id, chunk_key, page_num, deleted, updated_at
       ) VALUES (?, ?, ?, ?, ?, 0, ?)`,
    );

    // Acquire write lock before reading MAX(slot) so concurrent writers cannot collide
    this.beginImmediateWithRetry();
    try {
      const maxRow = this.db
        .prepare('SELECT COALESCE(MAX(slot), -1) AS max_slot FROM vector_slots')
        .get() as { max_slot: number | bigint };
      let nextSlot = Number(maxRow.max_slot) + 1;

      appendFileSync(this.codesPath, codesChunk);
      appendFileSync(this.vecsPath, vecsChunk);

      for (const entry of entries) {
        markSuperseded.run(nowIso, entry.catalogueId, entry.itemId, entry.chunkKey);
        insertSlot.run(
          nextSlot,
          entry.catalogueId,
          entry.itemId,
          entry.chunkKey,
          entry.pageNum ?? 1,
          nowIso,
        );
        nextSlot += 1;
      }
      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      this.recoverFromCrash();
      throw err;
    }

    return entries.length;
  }

  markDeleted(catalogueId: CatalogueId, itemId: string): number {
    const res = this.db
      .prepare(
        `UPDATE vector_slots SET deleted = 1, updated_at = ?
         WHERE catalogue_id = ? AND item_id = ? AND deleted = 0`,
      )
      .run(new Date().toISOString(), catalogueId, itemId);
    return Number(res.changes ?? 0);
  }

  compact(): { activeCount: number; reclaimedSlots: number } {
    const allRows = this.db
      .prepare(
        `SELECT slot, catalogue_id, item_id, chunk_key, page_num, updated_at
         FROM vector_slots
         WHERE deleted = 0
         ORDER BY slot ASC`,
      )
      .all() as Array<{
      slot: number | bigint;
      catalogue_id: string;
      item_id: string;
      chunk_key: string;
      page_num: number;
      updated_at: string;
    }>;

    const totalBefore = Number(
      (
        this.db.prepare('SELECT COUNT(*) AS cnt FROM vector_slots').get() as {
          cnt: number | bigint;
        }
      ).cnt,
    );

    const oldCodes = readFileSync(this.codesPath);
    const oldVecs = readFileSync(this.vecsPath);
    const newCodes = Buffer.allocUnsafe(allRows.length * this.codeBytes);
    const newVecs = Buffer.allocUnsafe(allRows.length * this.vecBytes);

    for (let newIdx = 0; newIdx < allRows.length; newIdx += 1) {
      const oldSlot = Number(allRows[newIdx].slot);
      oldCodes.copy(
        newCodes,
        newIdx * this.codeBytes,
        oldSlot * this.codeBytes,
        (oldSlot + 1) * this.codeBytes,
      );
      oldVecs.copy(
        newVecs,
        newIdx * this.vecBytes,
        oldSlot * this.vecBytes,
        (oldSlot + 1) * this.vecBytes,
      );
    }

    const codesTmp = `${this.codesPath}.tmp-${process.pid}-${Date.now()}`;
    const vecsTmp = `${this.vecsPath}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(codesTmp, newCodes);
    writeFileSync(vecsTmp, newVecs);

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec('DELETE FROM vector_slots');
      const insert = this.db.prepare(
        `INSERT INTO vector_slots (
           slot, catalogue_id, item_id, chunk_key, page_num, deleted, updated_at
         ) VALUES (?, ?, ?, ?, ?, 0, ?)`,
      );
      for (let newIdx = 0; newIdx < allRows.length; newIdx += 1) {
        const r = allRows[newIdx];
        insert.run(
          newIdx,
          r.catalogue_id,
          r.item_id,
          r.chunk_key,
          Number(r.page_num),
          r.updated_at,
        );
      }
      renameSync(codesTmp, this.codesPath);
      renameSync(vecsTmp, this.vecsPath);
      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      rmSync(codesTmp, { force: true });
      rmSync(vecsTmp, { force: true });
      throw err;
    }

    return {
      activeCount: allRows.length,
      reclaimedSlots: Math.max(0, totalBefore - allRows.length),
    };
  }

  search(
    queryVector: Float32Array,
    options: {
      topK?: number;
      shortlistK?: number;
      catalogueIds?: CatalogueId[];
      allowedCanonicalIds?: ReadonlySet<string>;
    } = {},
  ): VectorSearchHit[] {
    if (queryVector.length !== this.dims) {
      throw new IncompatibleModelError(
        `Query vector dimension mismatch for '${this.storeSlug}': expected ${this.dims}, got ${queryVector.length}.`,
      );
    }

    const maxRow = this.db
      .prepare('SELECT COALESCE(MAX(slot), -1) AS max_slot FROM vector_slots')
      .get() as { max_slot: number | bigint };
    const slotCount = Number(maxRow.max_slot) + 1;
    if (slotCount <= 0) return [];

    const allowedSlots = new Uint8Array(slotCount);
    const filterCats =
      options.catalogueIds && options.catalogueIds.length > 0
        ? new Set(options.catalogueIds)
        : null;

    const rows = this.db
      .prepare(
        'SELECT slot, catalogue_id, item_id, chunk_key, page_num FROM vector_slots WHERE deleted = 0',
      )
      .all() as Array<{
      slot: number | bigint;
      catalogue_id: string;
      item_id: string;
      chunk_key: string;
      page_num: number;
    }>;

    const rowBySlot = new Map<
      number,
      { catalogueId: string; itemId: string; chunkKey: string; pageNum: number }
    >();
    let allowedCount = 0;

    for (const r of rows) {
      const slot = Number(r.slot);
      if (slot < 0 || slot >= slotCount) continue;
      if (filterCats && !filterCats.has(r.catalogue_id)) continue;
      const canonical = toCanonicalId(r.catalogue_id, r.item_id);
      if (options.allowedCanonicalIds && !options.allowedCanonicalIds.has(canonical)) {
        continue;
      }
      allowedSlots[slot] = 1;
      allowedCount += 1;
      rowBySlot.set(slot, {
        catalogueId: r.catalogue_id,
        itemId: r.item_id,
        chunkKey: r.chunk_key,
        pageNum: Number(r.page_num),
      });
    }

    if (allowedCount === 0) return [];

    const topK = Math.max(1, Math.floor(options.topK ?? 20));
    const shortlistK = Math.max(topK, Math.floor(options.shortlistK ?? 480));

    // Stage 1: Scan compact 1-bit codes in memory
    const codesRaw = readFileSync(this.codesPath);
    const codesBuffer = new Uint8Array(codesRaw.buffer, codesRaw.byteOffset, codesRaw.byteLength);
    const shortlist = hammingShortlist({
      queryVector,
      codesBuffer,
      slotCount,
      dims: this.dims,
      allowedSlots,
      shortlistK,
    });

    if (shortlist.length === 0) return [];

    // Stage 2: Positionally read ONLY the shortlisted fp16 vectors from vecs.bin
    const vecsSize = existsSync(this.vecsPath) ? statSync(this.vecsPath).size : 0;
    const singleVecBytes = Buffer.allocUnsafe(this.vecBytes);
    const singleVecAligned = new Uint16Array(this.dims);
    const singleVecByteView = new Uint8Array(
      singleVecAligned.buffer,
      0,
      this.vecBytes,
    );
    const scoredHits: Array<{ slot: number; score: number; hamming: number }> = [];

    const fd = openSync(this.vecsPath, 'r');
    try {
      for (const candidate of shortlist) {
        const offset = candidate.slot * this.vecBytes;
        if (offset < 0 || offset + this.vecBytes > vecsSize) continue;
        const bytesRead = readSync(fd, singleVecBytes, 0, this.vecBytes, offset);
        if (bytesRead < this.vecBytes) continue;
        singleVecByteView.set(singleVecBytes);
        const score = dotProductFloat32WithFp16(
          queryVector,
          singleVecAligned,
          0,
          this.dims,
        );
        scoredHits.push({ slot: candidate.slot, score, hamming: candidate.hamming });
      }
    } finally {
      closeSync(fd);
    }

    scoredHits.sort((a, b) => b.score - a.score || a.hamming - b.hamming);
    return scoredHits
      .slice(0, topK)
      .map((h) => {
        const meta = rowBySlot.get(h.slot);
        if (!meta) return null;
        return {
          catalogueId: meta.catalogueId,
          itemId: meta.itemId,
          canonicalId: toCanonicalId(meta.catalogueId, meta.itemId),
          chunkKey: meta.chunkKey,
          pageNum: meta.pageNum,
          score: h.score,
          hamming: h.hamming,
        };
      })
      .filter((x): x is VectorSearchHit => x !== null);
  }

  /**
   * Reads an item's stored fp16 vector(s) directly from `vecs.bin` (zero model inference).
   * If multiple passage chunks exist for the item, averages and L2-normalizes them.
   */
  getItemVector(
    catalogueId: CatalogueId,
    itemId: string,
  ): { vector: Float32Array; slotCount: number; dims: number } | null {
    const rows = this.db
      .prepare(
        `SELECT slot FROM vector_slots
         WHERE catalogue_id = ? AND item_id = ? AND deleted = 0
         ORDER BY slot ASC`,
      )
      .all(catalogueId, itemId) as Array<{ slot: number | bigint }>;

    if (rows.length === 0) return null;

    const vecsSize = existsSync(this.vecsPath) ? statSync(this.vecsPath).size : 0;
    const sum = new Float32Array(this.dims);
    const singleVecBytes = Buffer.allocUnsafe(this.vecBytes);
    const singleVecAligned = new Uint16Array(this.dims);
    const singleVecByteView = new Uint8Array(
      singleVecAligned.buffer,
      0,
      this.vecBytes,
    );
    let readCount = 0;

    const fd = openSync(this.vecsPath, 'r');
    try {
      for (const r of rows) {
        const slot = Number(r.slot);
        const offset = slot * this.vecBytes;
        if (offset < 0 || offset + this.vecBytes > vecsSize) continue;
        const bytesRead = readSync(fd, singleVecBytes, 0, this.vecBytes, offset);
        if (bytesRead < this.vecBytes) continue;
        singleVecByteView.set(singleVecBytes);
        for (let d = 0; d < this.dims; d += 1) {
          sum[d] += float16ToFloat32(singleVecAligned[d]);
        }
        readCount += 1;
      }
    } finally {
      closeSync(fd);
    }

    if (readCount === 0) return null;
    if (readCount > 1) {
      const inv = 1 / readCount;
      for (let d = 0; d < this.dims; d += 1) {
        sum[d] *= inv;
      }
    }
    return {
      vector: l2Normalize(sum),
      slotCount: readCount,
      dims: this.dims,
    };
  }

  /**
   * Samples one representative vector per active `(catalogue_id, item_id)` with
   * fair round-robin stratification across catalogues when total > limit.
   */
  sampleItemVectors(
    options: { catalogueIds?: CatalogueId[]; limit?: number } = {},
  ): {
    samples: Array<{
      catalogueId: CatalogueId;
      itemId: string;
      canonicalId: string;
      vector: number[];
    }>;
    totalIndexedItems: number;
  } {
    const limit = Math.min(5000, Math.max(1, Math.floor(options.limit ?? 2000)));
    const where: string[] = ['deleted = 0'];
    const params: unknown[] = [];
    if (options.catalogueIds && options.catalogueIds.length > 0) {
      where.push('catalogue_id IN (SELECT value FROM json_each(?))');
      params.push(JSON.stringify(options.catalogueIds));
    }

    const rows = this.db
      .prepare(
        `SELECT catalogue_id, item_id, MIN(slot) AS slot
         FROM vector_slots
         WHERE ${where.join(' AND ')}
         GROUP BY catalogue_id, item_id
         ORDER BY slot ASC`,
      )
      .all(...params) as Array<{
      catalogue_id: string;
      item_id: string;
      slot: number | bigint;
    }>;

    const totalIndexedItems = rows.length;
    if (totalIndexedItems === 0) {
      return { samples: [], totalIndexedItems: 0 };
    }

    let chosen = rows;
    if (rows.length > limit) {
      const buckets = new Map<string, typeof rows>();
      for (const row of rows) {
        const list = buckets.get(row.catalogue_id) ?? [];
        list.push(row);
        buckets.set(row.catalogue_id, list);
      }
      const bucketList = Array.from(buckets.values());
      const stratified: typeof rows = [];
      let cursor = 0;
      while (stratified.length < limit) {
        let added = false;
        for (const b of bucketList) {
          if (cursor < b.length && stratified.length < limit) {
            stratified.push(b[cursor]);
            added = true;
          }
        }
        if (!added) break;
        cursor += 1;
      }
      chosen = stratified;
    }

    const vecsSize = existsSync(this.vecsPath) ? statSync(this.vecsPath).size : 0;
    const singleVecBytes = Buffer.allocUnsafe(this.vecBytes);
    const singleVecAligned = new Uint16Array(this.dims);
    const singleVecByteView = new Uint8Array(
      singleVecAligned.buffer,
      0,
      this.vecBytes,
    );

    const samples: Array<{
      catalogueId: CatalogueId;
      itemId: string;
      canonicalId: string;
      vector: number[];
    }> = [];

    const fd = openSync(this.vecsPath, 'r');
    try {
      for (const row of chosen) {
        const slot = Number(row.slot);
        const offset = slot * this.vecBytes;
        if (offset < 0 || offset + this.vecBytes > vecsSize) continue;
        const bytesRead = readSync(fd, singleVecBytes, 0, this.vecBytes, offset);
        if (bytesRead < this.vecBytes) continue;
        singleVecByteView.set(singleVecBytes);
        const vector = new Array<number>(this.dims);
        for (let d = 0; d < this.dims; d += 1) {
          vector[d] = Math.round(float16ToFloat32(singleVecAligned[d]) * 10000) / 10000;
        }
        samples.push({
          catalogueId: row.catalogue_id,
          itemId: row.item_id,
          canonicalId: toCanonicalId(row.catalogue_id, row.item_id),
          vector,
        });
      }
    } finally {
      closeSync(fd);
    }

    return { samples, totalIndexedItems };
  }

  getStats(): VectorStoreStats {
    const counts = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           COALESCE(SUM(CASE WHEN deleted = 0 THEN 1 ELSE 0 END), 0) AS active
         FROM vector_slots`,
      )
      .get() as { total: number | bigint; active: number | bigint };
    const totalSlots = Number(counts.total);
    const activeVectors = Number(counts.active);
    const codesBytes = existsSync(this.codesPath) ? statSync(this.codesPath).size : 0;
    const vecsBytes = existsSync(this.vecsPath) ? statSync(this.vecsPath).size : 0;
    return {
      storeSlug: this.storeSlug,
      modelSlug: this.modelSlug,
      dims: this.dims,
      totalSlots,
      activeVectors,
      deletedSlots: Math.max(0, totalSlots - activeVectors),
      codesBytes,
      vecsBytes,
      hasProbe: Boolean(this.manifest && this.manifest.probeVector.length > 0),
    };
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // ignore close errors
    }
  }
}
