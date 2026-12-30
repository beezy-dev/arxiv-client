import {
  createReadStream,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';

const require = createRequire(import.meta.url);

export function openSqliteDatabase(dbPath, { readOnly = false } = {}) {
  if (typeof globalThis.Bun !== 'undefined') {
    const bunSqliteId = 'bun:' + 'sqlite';
    const { Database } = require(bunSqliteId);
    return new Database(dbPath, readOnly ? { readonly: true } : { create: true });
  }
  const nodeSqliteId = 'node:' + 'sqlite';
  const { DatabaseSync } = require(nodeSqliteId);
  return readOnly ? new DatabaseSync(dbPath, { readOnly: true }) : new DatabaseSync(dbPath);
}

export const SCHEMA_VERSION = '3';

export function initPassageSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS content_files (
      catalogue_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      version TEXT NOT NULL,
      format TEXT NOT NULL DEFAULT 'pdf',
      file_hash TEXT NOT NULL,
      page_count INTEGER NOT NULL,
      indexed_at TEXT NOT NULL,
      status TEXT NOT NULL,
      PRIMARY KEY (catalogue_id, item_id, version)
    );

    CREATE TABLE IF NOT EXISTS content_pages (
      catalogue_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      version TEXT NOT NULL,
      page_num INTEGER NOT NULL,
      markdown TEXT NOT NULL,
      char_count INTEGER NOT NULL,
      has_images INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (catalogue_id, item_id, version, page_num)
    );

    CREATE TABLE IF NOT EXISTS content_chunks (
      id INTEGER PRIMARY KEY,
      content_key TEXT NOT NULL UNIQUE,
      text TEXT NOT NULL,
      token_est INTEGER NOT NULL,
      page_hint INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS content_occurrences (
      id INTEGER PRIMARY KEY,
      catalogue_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      version TEXT NOT NULL,
      page_num INTEGER NOT NULL,
      ordinal INTEGER NOT NULL,
      chunk_id INTEGER NOT NULL REFERENCES content_chunks(id),
      char_start INTEGER NOT NULL,
      char_end INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_content_occ_item
      ON content_occurrences(catalogue_id, item_id, version, page_num, ordinal);

    CREATE INDEX IF NOT EXISTS idx_content_occ_chunk
      ON content_occurrences(chunk_id);

    CREATE VIRTUAL TABLE IF NOT EXISTS content_chunks_fts USING fts5(
      text,
      content='',
      tokenize='unicode61 remove_diacritics 2'
    );

    CREATE TABLE IF NOT EXISTS content_low_text_pages (
      catalogue_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      version TEXT NOT NULL,
      page_num INTEGER NOT NULL,
      char_count INTEGER NOT NULL,
      has_images INTEGER NOT NULL,
      PRIMARY KEY (catalogue_id, item_id, version, page_num)
    );
  `);
}

const FIELD_COLUMN_MAP = new Map([
  ['id', 'id'],
  ['title', 'title'],
  ['authors', 'authors'],
  ['abstract', 'abstract'],
]);

/**
 * Safely converts free-form user search text into an FTS5 MATCH expression.
 * Each whitespace-separated term is double-quoted so characters like `-`, `:`,
 * `.`, `/`, and `*` never trigger FTS5 syntax errors.
 */
export function sanitizeFtsQuery(raw, field = 'all') {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';

  const column = FIELD_COLUMN_MAP.get(field) ?? null;
  const tokens = trimmed
    .split(/\s+/)
    .map((t) => t.replace(/"/g, '').trim())
    .filter((t) => t.length > 0);

  if (tokens.length === 0) return '';

  return tokens
    .map((token) => {
      const escaped = `"${token}"`;
      return column ? `${column}:${escaped}` : escaped;
    })
    .join(' AND ');
}

function parseIdYymm(id) {
  if (typeof id !== 'string') return '';
  const modern = /^(\d{4})\.\d{4,5}(?:v\d+)?$/.exec(id.trim());
  if (modern) return modern[1];
  const legacy = /^[a-z-]+(?:\.[A-Z]{2})?\/(\d{4})\d{3}(?:v\d+)?$/.exec(id.trim());
  if (legacy) return legacy[1];
  return '';
}

export function extractPublishedAt(paper) {
  const firstCreated = paper?.versions?.[0]?.created;
  if (firstCreated) {
    const ms = Date.parse(firstCreated);
    if (!Number.isNaN(ms)) {
      return new Date(ms).toISOString();
    }
  }
  if (typeof paper?.update_date === 'string' && paper.update_date.length >= 10) {
    return `${paper.update_date.slice(0, 10)}T00:00:00.000Z`;
  }
  return '';
}

export function extractYearMonth(paper) {
  const idYymm = parseIdYymm(paper?.id ?? '');
  const firstCreated = paper?.versions?.[0]?.created;
  let yearMonth = '';

  if (firstCreated) {
    const ms = Date.parse(firstCreated);
    if (!Number.isNaN(ms)) {
      const d = new Date(ms);
      yearMonth = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    }
  }
  if (!yearMonth && typeof paper?.update_date === 'string' && paper.update_date.length >= 7) {
    yearMonth = paper.update_date.slice(0, 7);
  }
  if (!yearMonth && idYymm.length === 4) {
    const yy = Number(idYymm.slice(0, 2));
    const yyyy = yy >= 90 ? `19${idYymm.slice(0, 2)}` : `20${idYymm.slice(0, 2)}`;
    yearMonth = `${yyyy}-${idYymm.slice(2, 4)}`;
  }

  const yymm =
    idYymm ||
    (yearMonth.length === 7 ? `${yearMonth.slice(2, 4)}${yearMonth.slice(5, 7)}` : '');

  return { yearMonth, yymm };
}

function normalizeYearMonth(raw) {
  const value = String(raw || '').trim();
  if (!value) return { yearMonth: null, yymm: null };
  const isoMatch = /^(\d{4})-(\d{2})$/.exec(value);
  if (isoMatch) {
    return {
      yearMonth: `${isoMatch[1]}-${isoMatch[2]}`,
      yymm: `${isoMatch[1].slice(2)}${isoMatch[2]}`,
    };
  }
  const yymmMatch = /^(\d{2})(\d{2})$/.exec(value);
  if (yymmMatch) {
    const yy = Number(yymmMatch[1]);
    const yyyy = yy >= 90 ? `19${yymmMatch[1]}` : `20${yymmMatch[1]}`;
    return {
      yearMonth: `${yyyy}-${yymmMatch[2]}`,
      yymm: value,
    };
  }
  return { yearMonth: null, yymm: null };
}

function removeIfExists(filePath) {
  try {
    if (existsSync(filePath)) {
      rmSync(filePath, { force: true });
    }
  } catch {
    // ignore cleanup errors
  }
}

export function isIndexValid(dbPath, sourcePath) {
  if (!existsSync(dbPath) || !existsSync(sourcePath)) {
    return false;
  }
  let db = null;
  try {
    const stat = statSync(sourcePath);
    db = openSqliteDatabase(dbPath, { readOnly: true });
    const rows = db.prepare('SELECT key, value FROM meta').all();
    const meta = new Map(rows.map((r) => [r.key, r.value]));
    return (
      meta.get('schema_version') === SCHEMA_VERSION &&
      meta.get('source_size') === String(stat.size) &&
      meta.get('source_mtime_ms') === String(Math.floor(stat.mtimeMs))
    );
  } catch {
    return false;
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close errors
    }
  }
}

export async function buildSqliteIndex({
  sourcePath,
  dbPath,
  onProgress,
  batchSize = 10_000,
  shouldAbort,
  yieldBetweenBatches = false,
}) {
  const sourceStat = statSync(sourcePath);
  const totalBytes = sourceStat.size;
  mkdirSync(dirname(dbPath), { recursive: true });

  const tmpPath = `${dbPath}.tmp`;
  removeIfExists(tmpPath);
  removeIfExists(`${tmpPath}-wal`);
  removeIfExists(`${tmpPath}-shm`);

  const db = openSqliteDatabase(tmpPath);
  try {
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = OFF;
      PRAGMA temp_store = MEMORY;
      PRAGMA cache_size = -65536;

      CREATE TABLE meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE papers (
        rowid INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        primary_category TEXT NOT NULL,
        categories TEXT NOT NULL,
        update_date TEXT NOT NULL,
        published_at TEXT NOT NULL,
        year_month TEXT NOT NULL,
        yymm TEXT NOT NULL,
        versions_count INTEGER NOT NULL,
        has_doi INTEGER NOT NULL,
        has_journal INTEGER NOT NULL,
        byte_offset INTEGER NOT NULL,
        byte_length INTEGER NOT NULL
      );

      CREATE TABLE paper_categories (
        category TEXT NOT NULL,
        paper_rowid INTEGER NOT NULL
      );

      CREATE TABLE category_counts (
        category TEXT PRIMARY KEY,
        count INTEGER NOT NULL
      );

      CREATE VIRTUAL TABLE papers_fts USING fts5(
        id,
        title,
        authors,
        abstract,
        categories,
        content='',
        tokenize='unicode61 remove_diacritics 2'
      );
    `);

    const insertPaper = db.prepare(`
      INSERT OR IGNORE INTO papers (
        rowid, id, primary_category, categories, update_date, published_at, year_month, yymm,
        versions_count, has_doi, has_journal, byte_offset, byte_length
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertCategory = db.prepare(`
      INSERT INTO paper_categories (category, paper_rowid) VALUES (?, ?)
    `);
    const insertFts = db.prepare(`
      INSERT INTO papers_fts (rowid, id, title, authors, abstract, categories)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    let indexedCount = 0;
    let bytesRead = 0;
    let inTx = false;
    let batchCount = 0;
    let nextRowId = 1;
    let lastReportAt = 0;

    const beginBatch = () => {
      if (!inTx) {
        db.exec('BEGIN');
        inTx = true;
      }
    };
    const commitBatch = () => {
      if (inTx) {
        db.exec('COMMIT');
        inTx = false;
        batchCount = 0;
      }
    };

    const indexLine = (lineBuf, lineStartOffset, lineByteLength) => {
      let trimLen = lineByteLength;
      if (trimLen > 0 && lineBuf[trimLen - 1] === 0x0d) {
        trimLen -= 1;
      }
      if (trimLen === 0) return;

      let paper;
      try {
        paper = JSON.parse(lineBuf.subarray(0, trimLen).toString('utf8'));
      } catch {
        return;
      }
      if (!paper || typeof paper.id !== 'string') return;

      const catsString = typeof paper.categories === 'string' ? paper.categories.trim() : '';
      const cats = catsString ? catsString.split(/\s+/).filter(Boolean) : [];
      const primaryCategory = cats[0] ?? 'unknown';
      const { yearMonth, yymm } = extractYearMonth(paper);
      const versionsCount = Array.isArray(paper.versions) ? paper.versions.length : 0;
      const hasDoi = typeof paper.doi === 'string' && paper.doi.trim().length > 0 ? 1 : 0;
      const hasJournal =
        typeof paper['journal-ref'] === 'string' && paper['journal-ref'].trim().length > 0 ? 1 : 0;
      const updateDate = typeof paper.update_date === 'string' ? paper.update_date : '';
      const publishedAt = extractPublishedAt(paper);

      beginBatch();
      const rowid = nextRowId++;
      const res = insertPaper.run(
        rowid,
        paper.id,
        primaryCategory,
        catsString,
        updateDate,
        publishedAt,
        yearMonth,
        yymm,
        versionsCount,
        hasDoi,
        hasJournal,
        lineStartOffset,
        trimLen,
      );
      const inserted = res && typeof res.changes === 'number' ? res.changes > 0 : true;
      if (inserted) {
        for (const cat of cats) {
          insertCategory.run(cat, rowid);
        }
        insertFts.run(
          rowid,
          paper.id,
          typeof paper.title === 'string' ? paper.title : '',
          typeof paper.authors === 'string' ? paper.authors : '',
          typeof paper.abstract === 'string' ? paper.abstract : '',
          catsString,
        );
        indexedCount += 1;
      }

      batchCount += 1;
      if (batchCount >= batchSize) {
        commitBatch();
      }

      if (onProgress && indexedCount - lastReportAt >= 25_000) {
        lastReportAt = indexedCount;
        onProgress({ indexedCount, bytesRead, totalBytes });
      }
    };

    const stream = createReadStream(sourcePath, { highWaterMark: 1024 * 1024 });
    let leftover = Buffer.alloc(0);
    let currentOffset = 0;

    for await (const rawChunk of stream) {
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      let searchStart = 0;
      let newlineIdx = chunk.indexOf(0x0a, searchStart);

      while (newlineIdx !== -1) {
        const piece = chunk.subarray(searchStart, newlineIdx);
        const lineBuf = leftover.length > 0 ? Buffer.concat([leftover, piece]) : piece;
        const lineByteLength = lineBuf.length;
        const lineStartOffset = currentOffset - leftover.length;
        leftover = Buffer.alloc(0);

        bytesRead = currentOffset + (newlineIdx - searchStart) + 1;
        indexLine(lineBuf, lineStartOffset, lineByteLength);

        currentOffset = bytesRead;
        searchStart = newlineIdx + 1;
        newlineIdx = chunk.indexOf(0x0a, searchStart);
      }

      if (shouldAbort && shouldAbort()) {
        throw new Error('INDEXING_ABORTED');
      }

      if (searchStart < chunk.length) {
        const tail = chunk.subarray(searchStart);
        leftover = leftover.length > 0 ? Buffer.concat([leftover, tail]) : Buffer.from(tail);
        currentOffset += tail.length;
        bytesRead = currentOffset;
      }

      if (yieldBetweenBatches && batchCount === 0) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }

    if (leftover.length > 0) {
      const lineStartOffset = currentOffset - leftover.length;
      indexLine(leftover, lineStartOffset, leftover.length);
    }

    commitBatch();

    db.exec(`
      CREATE INDEX idx_papers_published_at ON papers(published_at DESC, id DESC);
      CREATE INDEX idx_papers_update_date ON papers(update_date);
      CREATE INDEX idx_papers_year_month ON papers(year_month);
      CREATE INDEX idx_papers_yymm ON papers(yymm);
      CREATE INDEX idx_paper_categories_cat_row ON paper_categories(category, paper_rowid);
      INSERT INTO category_counts (category, count)
        SELECT category, COUNT(*) FROM paper_categories GROUP BY category;
    `);
    initPassageSchema(db);

    const insertMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');
    insertMeta.run('schema_version', SCHEMA_VERSION);
    insertMeta.run('source_size', String(sourceStat.size));
    insertMeta.run('source_mtime_ms', String(Math.floor(sourceStat.mtimeMs)));
    insertMeta.run('total_papers', String(indexedCount));

    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    db.exec('PRAGMA journal_mode = DELETE;');
    db.close();

    removeIfExists(`${dbPath}-wal`);
    removeIfExists(`${dbPath}-shm`);
    renameSync(tmpPath, dbPath);
    removeIfExists(`${tmpPath}-wal`);
    removeIfExists(`${tmpPath}-shm`);

    if (onProgress) {
      onProgress({ indexedCount, bytesRead: totalBytes, totalBytes });
    }
    return { indexedCount, totalBytes };
  } catch (err) {
    try {
      db.close();
    } catch {
      // ignore close error
    }
    removeIfExists(tmpPath);
    removeIfExists(`${tmpPath}-wal`);
    removeIfExists(`${tmpPath}-shm`);
    throw err;
  }
}

async function hydrateSpans(sourcePath, spans) {
  if (!spans || spans.length === 0) return [];
  const handle = await open(sourcePath, 'r');
  try {
    const items = [];
    for (const span of spans) {
      const buf = Buffer.allocUnsafe(span.byte_length);
      const { bytesRead } = await handle.read(buf, 0, span.byte_length, span.byte_offset);
      const text = buf.subarray(0, bytesRead).toString('utf8').trim();
      if (text) {
        items.push(JSON.parse(text));
      }
    }
    return items;
  } finally {
    await handle.close();
  }
}

export class SqliteCatalogReader {
  constructor(dbPath, sourcePath) {
    this.dbPath = dbPath;
    this.sourcePath = sourcePath;
    this.db = openSqliteDatabase(dbPath, { readOnly: true });
    this.totalPapers = this.#readTotalCount();
  }

  #readTotalCount() {
    const row = this.db
      .prepare("SELECT value FROM meta WHERE key = 'total_papers'")
      .get();
    return row ? Number(row.value) : 0;
  }

  getTotalCount() {
    return this.totalPapers;
  }

  getTopCategories(limit = 50) {
    const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
    return this.db
      .prepare('SELECT category AS code, count FROM category_counts ORDER BY count DESC LIMIT ?')
      .all(safeLimit);
  }

  async getPaperById(id) {
    const cleanId = String(id || '').trim();
    if (!cleanId) return null;
    const row = this.db
      .prepare('SELECT byte_offset, byte_length FROM papers WHERE id = ?')
      .get(cleanId);
    if (!row) return null;
    const [paper] = await hydrateSpans(this.sourcePath, [row]);
    return paper ?? null;
  }

  async queryPapers(query = {}) {
    const start = Date.now();
    const page = Math.max(1, Math.floor(query.page ?? 1));
    const pageSize = Math.min(100, Math.max(1, Math.floor(query.pageSize ?? 20)));
    const offset =
      typeof query.offset === 'number' && Number.isFinite(query.offset) && query.offset >= 0
        ? Math.floor(query.offset)
        : (page - 1) * pageSize;

    const field = query.field ?? 'all';
    const baseFts = sanitizeFtsQuery(query.q ?? '', field);
    const authorFts = sanitizeFtsQuery(query.author ?? '', 'authors');
    const titleFts = sanitizeFtsQuery(query.title ?? '', 'title');
    const ftsMatch = [baseFts, authorFts, titleFts].filter(Boolean).join(' AND ');

    const categories = Array.from(
      new Set([
        ...(Array.isArray(query.categories) ? query.categories : []),
        ...(typeof query.category === 'string' && query.category.trim()
          ? [query.category.trim()]
          : []),
      ]),
    ).filter(Boolean);
    const excludeCategories = Array.from(
      new Set(Array.isArray(query.excludeCategories) ? query.excludeCategories : []),
    ).filter(Boolean);

    const normYm = normalizeYearMonth(query.yearMonth);
    const publishedAfter =
      typeof query.publishedAfter === 'string' && query.publishedAfter.trim()
        ? query.publishedAfter.trim().length === 10
          ? `${query.publishedAfter.trim()}T00:00:00.000Z`
          : query.publishedAfter.trim()
        : '';
    const publishedBefore =
      typeof query.publishedBefore === 'string' && query.publishedBefore.trim()
        ? query.publishedBefore.trim().length === 10
          ? `${query.publishedBefore.trim()}T23:59:59.999Z`
          : query.publishedBefore.trim()
        : '';

    const hasDoi = Boolean(query.hasDoi);
    const noDoi = Boolean(query.noDoi);
    const hasJournal = Boolean(query.hasJournal);
    const noJournal = Boolean(query.noJournal);
    const hasIdsFilter = Array.isArray(query.ids);
    const hasExcludeIdsFilter =
      Array.isArray(query.excludeIds) && query.excludeIds.length > 0;

    if (hasIdsFilter && query.ids.length === 0) {
      return {
        items: [],
        page,
        pageSize,
        total: 0,
        hasMore: false,
        mode: 'indexed',
        partial: false,
        queryTimeMs: Date.now() - start,
      };
    }

    const joins = [];
    const where = [];
    const params = [];

    if (hasIdsFilter) {
      where.push('papers.id IN (SELECT value FROM json_each(?))');
      params.push(JSON.stringify(query.ids));
    }
    if (hasExcludeIdsFilter) {
      where.push('papers.id NOT IN (SELECT value FROM json_each(?))');
      params.push(JSON.stringify(query.excludeIds));
    }

    if (ftsMatch) {
      joins.push('INNER JOIN papers_fts ON papers_fts.rowid = papers.rowid');
      where.push('papers_fts MATCH ?');
      params.push(ftsMatch);
    }
    if (categories.length === 1) {
      where.push(
        'EXISTS (SELECT 1 FROM paper_categories pc WHERE pc.paper_rowid = papers.rowid AND pc.category = ?)',
      );
      params.push(categories[0]);
    } else if (categories.length > 1) {
      where.push(
        'EXISTS (SELECT 1 FROM paper_categories pc WHERE pc.paper_rowid = papers.rowid AND pc.category IN (SELECT value FROM json_each(?)))',
      );
      params.push(JSON.stringify(categories));
    }
    if (excludeCategories.length > 0) {
      where.push(
        'NOT EXISTS (SELECT 1 FROM paper_categories pc_ex WHERE pc_ex.paper_rowid = papers.rowid AND pc_ex.category IN (SELECT value FROM json_each(?)))',
      );
      params.push(JSON.stringify(excludeCategories));
    }
    if (normYm.yearMonth || normYm.yymm) {
      where.push('(papers.year_month = ? OR papers.yymm = ?)');
      params.push(normYm.yearMonth ?? '', normYm.yymm ?? '');
    }
    if (publishedAfter) {
      where.push('papers.published_at >= ?');
      params.push(publishedAfter);
    }
    if (publishedBefore) {
      where.push('papers.published_at <= ?');
      params.push(publishedBefore);
    }
    if (hasDoi) {
      where.push('papers.has_doi = 1');
    }
    if (noDoi) {
      where.push('papers.has_doi = 0');
    }
    if (hasJournal) {
      where.push('papers.has_journal = 1');
    }
    if (noJournal) {
      where.push('papers.has_journal = 0');
    }

    const fromClause = `FROM papers ${joins.join(' ')}`;
    const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

    let orderBy;
    const sort = query.sort ?? (ftsMatch ? 'relevance' : 'newest');
    if (sort === 'relevance' && ftsMatch) {
      orderBy = 'ORDER BY bm25(papers_fts)';
    } else if (sort === 'newest') {
      orderBy = 'ORDER BY papers.published_at DESC, papers.id DESC';
    } else if (sort === 'oldest') {
      orderBy = 'ORDER BY papers.published_at ASC, papers.id ASC';
    } else if (sort === 'id_desc') {
      orderBy = 'ORDER BY papers.id DESC';
    } else {
      orderBy = 'ORDER BY papers.id ASC';
    }

    const hasFilters = where.length > 0;
    const total = hasFilters
      ? Number(
          this.db
            .prepare(`SELECT COUNT(*) AS cnt ${fromClause} ${whereClause}`)
            .get(...params).cnt,
        )
      : this.totalPapers;

    const rows = this.db
      .prepare(
        `SELECT papers.byte_offset, papers.byte_length ${fromClause} ${whereClause} ${orderBy} LIMIT ? OFFSET ?`,
      )
      .all(...params, pageSize, offset);

    const items = await hydrateSpans(this.sourcePath, rows);
    return {
      items,
      page,
      pageSize,
      total,
      hasMore: offset + items.length < total,
      mode: 'indexed',
      partial: false,
      queryTimeMs: Date.now() - start,
    };
  }

  close() {
    try {
      this.db.close();
    } catch {
      // ignore close errors
    }
  }
}
