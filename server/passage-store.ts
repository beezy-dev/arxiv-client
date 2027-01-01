import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type {
  CatalogueId,
  DocumentMarkdownResponse,
  ExtractedPageMarkdown,
  ItemFormat,
  PassageChunkRow,
  PassageMatch,
  PassageSearchResponse,
} from './types.ts';
import { chunkPageText, toCanonicalId, type TextChunk } from './chunker.ts';
import {
  initPassageSchema,
  openSqliteDatabase,
  sanitizeFtsQuery,
  type SqliteDatabaseLike,
} from './sqlite-core.mjs';

export const LOW_TEXT_CHAR_THRESHOLD = 80;

export interface IndexedContentFileRecord {
  catalogue_id: string;
  item_id: string;
  version: string;
  format: string;
  file_hash: string;
  page_count: number;
  indexed_at: string;
  status: string;
}

export interface UpsertIndexedPageInput {
  pageNum: number;
  markdown: string;
  charCount: number;
  hasImages: boolean;
  chunks: TextChunk[];
}

export interface UpsertIndexedDocumentInput {
  catalogueId: CatalogueId;
  itemId: string;
  version: string;
  format?: string;
  fileHash: string;
  pages: UpsertIndexedPageInput[];
}

export interface UpsertIndexedDocumentResult {
  catalogueId: CatalogueId;
  itemId: string;
  canonicalId: string;
  version: string;
  pageCount: number;
  totalChunks: number;
  newChunks: number;
  reusedChunks: number;
  lowTextPages: number;
}

export interface SearchPassagesOptions {
  q: string;
  catalogueId?: CatalogueId;
  itemId?: string;
  itemIds?: string[];
  limit?: number;
  offset?: number;
}

export interface PassageStoreStats {
  indexedFiles: number;
  totalChunks: number;
  totalOccurrences: number;
  lowTextPages: number;
}

export function extractQueryTerms(query: string): string[] {
  if (!query) return [];
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const raw of query.split(/\s+/)) {
    const clean = raw.replace(/^["'()]+|["'(),.;:!?]+$/g, '').trim();
    if (clean.length < 2) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      terms.push(clean);
    }
  }
  return terms;
}

/**
 * Generates a centered excerpt in TypeScript because contentless FTS5 tables
 * (`content=''`) do not support SQLite's built-in `snippet()` function.
 */
export function buildPassageExcerpt(
  text: string,
  query: string,
  maxLen = 240,
): { snippet: string; matchedTerms: string[] } {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (!flat) {
    return { snippet: '', matchedTerms: [] };
  }
  const lower = flat.toLowerCase();
  const terms = extractQueryTerms(query);
  const matchedTerms: string[] = [];
  let firstMatchIdx = -1;

  for (const term of terms) {
    const idx = lower.indexOf(term.toLowerCase());
    if (idx !== -1) {
      matchedTerms.push(term);
      if (firstMatchIdx === -1 || idx < firstMatchIdx) {
        firstMatchIdx = idx;
      }
    }
  }

  if (flat.length <= maxLen) {
    return { snippet: flat, matchedTerms };
  }

  const center = firstMatchIdx === -1 ? 0 : firstMatchIdx;
  let start = Math.max(0, center - Math.floor(maxLen * 0.35));
  let end = Math.min(flat.length, start + maxLen);
  if (end === flat.length) {
    start = Math.max(0, end - maxLen);
  }

  if (start > 0) {
    const ws = flat.indexOf(' ', start);
    if (ws !== -1 && ws < start + 24) {
      start = ws + 1;
    }
  }
  if (end < flat.length) {
    const ws = flat.lastIndexOf(' ', end);
    if (ws > start + Math.floor(maxLen * 0.6)) {
      end = ws;
    }
  }

  const prefix = start > 0 ? '…' : '';
  const suffix = end < flat.length ? '…' : '';
  return {
    snippet: `${prefix}${flat.slice(start, end).trim()}${suffix}`,
    matchedTerms,
  };
}

function isLockError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /SQLITE_BUSY|database is locked|SQLITE_LOCKED/i.test(msg);
}

export class PassageStore {
  readonly dbPath: string;
  private readonly db: SqliteDatabaseLike;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = openSqliteDatabase(dbPath, { readOnly: false });
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA temp_store = MEMORY;
    `);
    initPassageSchema(this.db);
  }

  private runWriteTransaction<T>(fn: () => T): T {
    const maxRetries = 5;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      try {
        this.db.exec('BEGIN IMMEDIATE');
        try {
          const result = fn();
          this.db.exec('COMMIT');
          return result;
        } catch (innerErr) {
          try {
            this.db.exec('ROLLBACK');
          } catch {
            // ignore rollback error
          }
          throw innerErr;
        }
      } catch (err) {
        if (!isLockError(err) || attempt === maxRetries) {
          throw err;
        }
        const waitMs = 20 * (attempt + 1);
        const until = Date.now() + waitMs;
        while (Date.now() < until) {
          // short synchronous spin backoff between SQLITE_BUSY retries
        }
      }
    }
    throw new Error('Failed to acquire write lock.');
  }

  getIndexedFile(
    catalogueId: CatalogueId,
    itemId: string,
    version: string,
  ): IndexedContentFileRecord | null {
    const row = this.db
      .prepare(
        `SELECT catalogue_id, item_id, version, format, file_hash, page_count, indexed_at, status
         FROM content_files
         WHERE catalogue_id = ? AND item_id = ? AND version = ?`,
      )
      .get(catalogueId, itemId, version);
    return (row as IndexedContentFileRecord | undefined) ?? null;
  }

  upsertIndexedDocument(
    input: UpsertIndexedDocumentInput,
  ): UpsertIndexedDocumentResult {
    const format = input.format ?? 'pdf';
    const indexedAt = new Date().toISOString();
    const canonicalId = toCanonicalId(input.catalogueId, input.itemId);

    return this.runWriteTransaction(() => {
      this.db
        .prepare(
          'DELETE FROM content_occurrences WHERE catalogue_id = ? AND item_id = ? AND version = ?',
        )
        .run(input.catalogueId, input.itemId, input.version);
      this.db
        .prepare(
          'DELETE FROM content_pages WHERE catalogue_id = ? AND item_id = ? AND version = ?',
        )
        .run(input.catalogueId, input.itemId, input.version);
      this.db
        .prepare(
          'DELETE FROM content_low_text_pages WHERE catalogue_id = ? AND item_id = ? AND version = ?',
        )
        .run(input.catalogueId, input.itemId, input.version);

      const insertPage = this.db.prepare(
        `INSERT INTO content_pages (
          catalogue_id, item_id, version, page_num, markdown, char_count, has_images
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      const insertLowText = this.db.prepare(
        `INSERT INTO content_low_text_pages (
          catalogue_id, item_id, version, page_num, char_count, has_images
        ) VALUES (?, ?, ?, ?, ?, ?)`,
      );
      const findChunkByKey = this.db.prepare(
        'SELECT id FROM content_chunks WHERE content_key = ?',
      );
      const insertChunk = this.db.prepare(
        'INSERT INTO content_chunks (content_key, text, token_est, page_hint) VALUES (?, ?, ?, ?)',
      );
      const insertFts = this.db.prepare(
        'INSERT INTO content_chunks_fts (rowid, text) VALUES (?, ?)',
      );
      const insertOcc = this.db.prepare(
        `INSERT INTO content_occurrences (
          catalogue_id, item_id, version, page_num, ordinal, chunk_id, char_start, char_end
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      let totalChunks = 0;
      let newChunks = 0;
      let reusedChunks = 0;
      let lowTextPages = 0;

      for (const page of input.pages) {
        const hasImagesInt = page.hasImages ? 1 : 0;
        insertPage.run(
          input.catalogueId,
          input.itemId,
          input.version,
          page.pageNum,
          page.markdown,
          page.charCount,
          hasImagesInt,
        );

        if (page.charCount < LOW_TEXT_CHAR_THRESHOLD) {
          insertLowText.run(
            input.catalogueId,
            input.itemId,
            input.version,
            page.pageNum,
            page.charCount,
            hasImagesInt,
          );
          lowTextPages += 1;
        }

        for (const chunk of page.chunks) {
          totalChunks += 1;
          const existing = findChunkByKey.get(chunk.contentKey) as
            | { id: number | bigint }
            | undefined;
          let chunkId: number;
          if (existing) {
            chunkId = Number(existing.id);
            reusedChunks += 1;
          } else {
            const res = insertChunk.run(
              chunk.contentKey,
              chunk.text,
              chunk.tokenEst,
              page.pageNum,
            );
            chunkId = Number(res.lastInsertRowid);
            insertFts.run(chunkId, chunk.text);
            newChunks += 1;
          }

          insertOcc.run(
            input.catalogueId,
            input.itemId,
            input.version,
            page.pageNum,
            chunk.ordinal,
            chunkId,
            chunk.charStart,
            chunk.charEnd,
          );
        }
      }

      this.db
        .prepare(
          `INSERT INTO content_files (
            catalogue_id, item_id, version, format, file_hash, page_count, indexed_at, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'indexed')
          ON CONFLICT(catalogue_id, item_id, version) DO UPDATE SET
            format = excluded.format,
            file_hash = excluded.file_hash,
            page_count = excluded.page_count,
            indexed_at = excluded.indexed_at,
            status = excluded.status`,
        )
        .run(
          input.catalogueId,
          input.itemId,
          input.version,
          format,
          input.fileHash,
          input.pages.length,
          indexedAt,
        );

      this.pruneOrphanedChunks();

      return {
        catalogueId: input.catalogueId,
        itemId: input.itemId,
        canonicalId,
        version: input.version,
        pageCount: input.pages.length,
        totalChunks,
        newChunks,
        reusedChunks,
        lowTextPages,
      };
    });
  }

  private pruneOrphanedChunks(): number {
    const orphans = this.db
      .prepare(
        `SELECT id, text
         FROM content_chunks
         WHERE NOT EXISTS (
           SELECT 1 FROM content_occurrences co WHERE co.chunk_id = content_chunks.id
         )`,
      )
      .all() as Array<{ id: number | bigint; text: string }>;

    if (orphans.length === 0) return 0;

    const deleteFts = this.db.prepare(
      "INSERT INTO content_chunks_fts(content_chunks_fts, rowid, text) VALUES('delete', ?, ?)",
    );
    const deleteChunk = this.db.prepare(
      'DELETE FROM content_chunks WHERE id = ?',
    );

    for (const orphan of orphans) {
      const id = Number(orphan.id);
      deleteFts.run(id, orphan.text);
      deleteChunk.run(id);
    }

    return orphans.length;
  }

  /**
   * Updates a single page's Markdown transcript (e.g., from the OCR workspace),
   * re-chunking and indexing it into FTS5 immediately while pruning orphans.
   */
  upsertPageTranscript(input: {
    catalogueId: CatalogueId;
    itemId: string;
    version: string;
    pageNum: number;
    markdown: string;
    format?: ItemFormat;
  }): { chunksIndexed: number } {
    const pageNum = Math.max(1, Math.floor(input.pageNum));
    const markdown = input.markdown.trim();
    const charCount = markdown.length;
    const chunks = chunkPageText(markdown);

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          'DELETE FROM content_occurrences WHERE catalogue_id = ? AND item_id = ? AND version = ? AND page_num = ?',
        )
        .run(input.catalogueId, input.itemId, input.version, pageNum);
      this.db
        .prepare(
          'DELETE FROM content_pages WHERE catalogue_id = ? AND item_id = ? AND version = ? AND page_num = ?',
        )
        .run(input.catalogueId, input.itemId, input.version, pageNum);
      this.db
        .prepare(
          'DELETE FROM content_low_text_pages WHERE catalogue_id = ? AND item_id = ? AND version = ? AND page_num = ?',
        )
        .run(input.catalogueId, input.itemId, input.version, pageNum);

      this.db
        .prepare(
          `INSERT INTO content_pages (
            catalogue_id, item_id, version, page_num, markdown, char_count, has_images
          ) VALUES (?, ?, ?, ?, ?, ?, 0)`,
        )
        .run(
          input.catalogueId,
          input.itemId,
          input.version,
          pageNum,
          markdown,
          charCount,
        );

      if (charCount < LOW_TEXT_CHAR_THRESHOLD) {
        this.db
          .prepare(
            `INSERT INTO content_low_text_pages (
              catalogue_id, item_id, version, page_num, char_count, has_images
            ) VALUES (?, ?, ?, ?, ?, 0)`,
          )
          .run(input.catalogueId, input.itemId, input.version, pageNum, charCount);
      }

      const findChunkByKey = this.db.prepare(
        'SELECT id FROM content_chunks WHERE content_key = ?',
      );
      const insertChunk = this.db.prepare(
        'INSERT INTO content_chunks (content_key, text, token_est, page_hint) VALUES (?, ?, ?, ?)',
      );
      const insertFts = this.db.prepare(
        'INSERT INTO content_chunks_fts (rowid, text) VALUES (?, ?)',
      );
      const insertOcc = this.db.prepare(
        `INSERT INTO content_occurrences (
          catalogue_id, item_id, version, page_num, ordinal, chunk_id, char_start, char_end
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      for (const chunk of chunks) {
        const existing = findChunkByKey.get(chunk.contentKey) as
          | { id: number | bigint }
          | undefined;
        let chunkId: number;
        if (existing) {
          chunkId = Number(existing.id);
        } else {
          const res = insertChunk.run(
            chunk.contentKey,
            chunk.text,
            chunk.tokenEst,
            pageNum,
          );
          chunkId = Number(res.lastInsertRowid);
          insertFts.run(chunkId, chunk.text);
        }
        insertOcc.run(
          input.catalogueId,
          input.itemId,
          input.version,
          pageNum,
          chunk.ordinal,
          chunkId,
          chunk.charStart,
          chunk.charEnd,
        );
      }

      const existingFile = this.getIndexedFile(
        input.catalogueId,
        input.itemId,
        input.version,
      );
      const nextPageCount = Math.max(existingFile?.page_count ?? 0, pageNum);
      this.db
        .prepare(
          `INSERT INTO content_files (
            catalogue_id, item_id, version, format, file_hash, page_count, indexed_at, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'indexed')
          ON CONFLICT(catalogue_id, item_id, version) DO UPDATE SET
            page_count = MAX(content_files.page_count, excluded.page_count),
            indexed_at = excluded.indexed_at,
            status = 'indexed'`,
        )
        .run(
          input.catalogueId,
          input.itemId,
          input.version,
          existingFile?.format ?? input.format ?? 'pdf',
          existingFile?.file_hash ?? 'ocr-manual',
          nextPageCount,
          new Date().toISOString(),
        );

      this.pruneOrphanedChunks();
      this.db.exec('COMMIT');
      return { chunksIndexed: chunks.length };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  getDocumentMarkdown(
    catalogueId: CatalogueId,
    itemId: string,
    version: string,
  ): DocumentMarkdownResponse | null {
    const file = this.getIndexedFile(catalogueId, itemId, version);
    if (!file || file.status !== 'indexed') {
      return null;
    }

    const rows = this.db
      .prepare(
        `SELECT page_num, markdown, char_count, has_images
         FROM content_pages
         WHERE catalogue_id = ? AND item_id = ? AND version = ?
         ORDER BY page_num ASC`,
      )
      .all(catalogueId, itemId, version) as Array<{
      page_num: number;
      markdown: string;
      char_count: number;
      has_images: number;
    }>;

    const pages: ExtractedPageMarkdown[] = rows.map((row) => ({
      pageNum: Number(row.page_num),
      markdown: row.markdown,
      charCount: Number(row.char_count),
      lowText: Number(row.char_count) < LOW_TEXT_CHAR_THRESHOLD,
      hasImages: Boolean(row.has_images),
    }));

    const fullMarkdown = pages
      .map(
        (p) =>
          `## Page ${p.pageNum}\n\n${p.markdown || '_No extractable text on this page._'}`,
      )
      .join('\n\n---\n\n');

    return {
      catalogueId,
      itemId,
      canonicalId: toCanonicalId(catalogueId, itemId),
      version,
      pageCount: pages.length,
      pages,
      fullMarkdown,
    };
  }

  searchPassages(options: SearchPassagesOptions): PassageSearchResponse {
    const start = Date.now();
    const limit = Math.min(100, Math.max(1, Math.floor(options.limit ?? 20)));
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    const ftsQuery = sanitizeFtsQuery(options.q ?? '', 'all');

    if (!ftsQuery) {
      return {
        items: [],
        total: 0,
        offset,
        limit,
        hasMore: false,
        queryTimeMs: Date.now() - start,
      };
    }

    if (Array.isArray(options.itemIds) && options.itemIds.length === 0) {
      return {
        items: [],
        total: 0,
        offset,
        limit,
        hasMore: false,
        queryTimeMs: Date.now() - start,
      };
    }

    const where: string[] = ['content_chunks_fts MATCH ?'];
    const params: unknown[] = [ftsQuery];

    if (options.catalogueId) {
      where.push('co.catalogue_id = ?');
      params.push(options.catalogueId);
    }
    if (options.itemId) {
      where.push('co.item_id = ?');
      params.push(options.itemId);
    } else if (Array.isArray(options.itemIds)) {
      where.push('co.item_id IN (SELECT value FROM json_each(?))');
      params.push(JSON.stringify(options.itemIds));
    }

    const whereSql = where.join(' AND ');
    const countRow = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM content_chunks_fts
         INNER JOIN content_occurrences co ON co.chunk_id = content_chunks_fts.rowid
         WHERE ${whereSql}`,
      )
      .get(...params) as { cnt: number };
    const total = Number(countRow.cnt);

    const rows = this.db
      .prepare(
        `SELECT
           co.catalogue_id,
           co.item_id,
           co.version,
           co.page_num,
           co.ordinal,
           co.char_start,
           co.char_end,
           cc.text,
           bm25(content_chunks_fts) AS rank
         FROM content_chunks_fts
         INNER JOIN content_chunks cc ON cc.id = content_chunks_fts.rowid
         INNER JOIN content_occurrences co ON co.chunk_id = cc.id
         WHERE ${whereSql}
         ORDER BY rank ASC, co.page_num ASC, co.ordinal ASC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as Array<{
      catalogue_id: string;
      item_id: string;
      version: string;
      page_num: number;
      ordinal: number;
      char_start: number;
      char_end: number;
      text: string;
      rank: number;
    }>;

    const items: PassageMatch[] = rows.map((row) => {
      const { snippet, matchedTerms } = buildPassageExcerpt(row.text, options.q);
      return {
        catalogueId: row.catalogue_id,
        itemId: row.item_id,
        canonicalId: toCanonicalId(row.catalogue_id, row.item_id),
        paperId: row.item_id,
        version: row.version,
        pageNum: Number(row.page_num),
        ordinal: Number(row.ordinal),
        charStart: Number(row.char_start),
        charEnd: Number(row.char_end),
        snippet,
        text: row.text,
        score: Number(row.rank),
        matchedTerms,
      };
    });

    return {
      items,
      total,
      offset,
      limit,
      hasMore: offset + items.length < total,
      queryTimeMs: Date.now() - start,
    };
  }

  getPassagesForItems(
    catalogueId: CatalogueId,
    itemIds: string[],
    q: string,
    maxPerItem = 2,
  ): Record<string, PassageMatch[]> {
    const grouped: Record<string, PassageMatch[]> = {};
    if (!q.trim() || itemIds.length === 0) return grouped;

    const res = this.searchPassages({
      q,
      catalogueId,
      itemIds,
      limit: Math.min(100, itemIds.length * Math.max(1, maxPerItem) * 2),
      offset: 0,
    });

    for (const match of res.items) {
      const bucket = grouped[match.itemId] ?? [];
      if (bucket.length < maxPerItem) {
        bucket.push(match);
        grouped[match.itemId] = bucket;
      }
    }
    return grouped;
  }

  getPassagesForCanonicalItems(
    items: Array<{ catalogueId: CatalogueId; itemId: string }>,
    q: string,
    maxPerItem = 2,
  ): Record<string, PassageMatch[]> {
    const grouped: Record<string, PassageMatch[]> = {};
    if (!q.trim() || items.length === 0) return grouped;

    const byCatalogue = new Map<CatalogueId, string[]>();
    for (const item of items) {
      const list = byCatalogue.get(item.catalogueId) ?? [];
      list.push(item.itemId);
      byCatalogue.set(item.catalogueId, list);
    }

    for (const [catalogueId, itemIds] of byCatalogue.entries()) {
      const res = this.searchPassages({
        q,
        catalogueId,
        itemIds,
        limit: Math.min(100, itemIds.length * Math.max(1, maxPerItem) * 2),
        offset: 0,
      });
      for (const match of res.items) {
        const bucket = grouped[match.canonicalId] ?? [];
        if (bucket.length < maxPerItem) {
          bucket.push(match);
          grouped[match.canonicalId] = bucket;
        }
      }
    }

    return grouped;
  }

  deleteDocument(
    catalogueId: CatalogueId,
    itemId: string,
    version?: string,
  ): void {
    this.runWriteTransaction(() => {
      if (version) {
        this.db
          .prepare(
            'DELETE FROM content_occurrences WHERE catalogue_id = ? AND item_id = ? AND version = ?',
          )
          .run(catalogueId, itemId, version);
        this.db
          .prepare(
            'DELETE FROM content_pages WHERE catalogue_id = ? AND item_id = ? AND version = ?',
          )
          .run(catalogueId, itemId, version);
        this.db
          .prepare(
            'DELETE FROM content_low_text_pages WHERE catalogue_id = ? AND item_id = ? AND version = ?',
          )
          .run(catalogueId, itemId, version);
        this.db
          .prepare(
            'DELETE FROM content_files WHERE catalogue_id = ? AND item_id = ? AND version = ?',
          )
          .run(catalogueId, itemId, version);
      } else {
        this.db
          .prepare(
            'DELETE FROM content_occurrences WHERE catalogue_id = ? AND item_id = ?',
          )
          .run(catalogueId, itemId);
        this.db
          .prepare(
            'DELETE FROM content_pages WHERE catalogue_id = ? AND item_id = ?',
          )
          .run(catalogueId, itemId);
        this.db
          .prepare(
            'DELETE FROM content_low_text_pages WHERE catalogue_id = ? AND item_id = ?',
          )
          .run(catalogueId, itemId);
        this.db
          .prepare(
            'DELETE FROM content_files WHERE catalogue_id = ? AND item_id = ?',
          )
          .run(catalogueId, itemId);
      }
      this.pruneOrphanedChunks();
    });
  }

  listAllPassageChunks(
    options: { catalogueId?: string; limit?: number; offset?: number } = {},
  ): PassageChunkRow[] {
    const limit = Math.min(500, Math.max(1, Math.floor(options.limit ?? 100)));
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    const where: string[] = [];
    const params: unknown[] = [];

    if (options.catalogueId) {
      where.push('co.catalogue_id = ?');
      params.push(options.catalogueId);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT
           co.catalogue_id,
           co.item_id,
           co.version,
           co.page_num,
           cc.content_key,
           cc.text
         FROM content_occurrences co
         INNER JOIN content_chunks cc ON cc.id = co.chunk_id
         ${whereSql}
         ORDER BY co.id ASC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as Array<{
      catalogue_id: string;
      item_id: string;
      version: string;
      page_num: number;
      content_key: string;
      text: string;
    }>;

    return rows.map((r) => ({
      catalogueId: r.catalogue_id,
      itemId: r.item_id,
      version: r.version,
      pageNum: Number(r.page_num),
      contentKey: r.content_key,
      text: r.text,
    }));
  }

  getStats(): PassageStoreStats {
    const indexedFiles = Number(
      (
        this.db
          .prepare("SELECT COUNT(*) AS cnt FROM content_files WHERE status = 'indexed'")
          .get() as { cnt: number }
      ).cnt,
    );
    const totalChunks = Number(
      (this.db.prepare('SELECT COUNT(*) AS cnt FROM content_chunks').get() as { cnt: number })
        .cnt,
    );
    const totalOccurrences = Number(
      (
        this.db
          .prepare('SELECT COUNT(*) AS cnt FROM content_occurrences')
          .get() as { cnt: number }
      ).cnt,
    );
    const lowTextPages = Number(
      (
        this.db
          .prepare('SELECT COUNT(*) AS cnt FROM content_low_text_pages')
          .get() as { cnt: number }
      ).cnt,
    );

    return { indexedFiles, totalChunks, totalOccurrences, lowTextPages };
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // ignore close errors
    }
  }
}
