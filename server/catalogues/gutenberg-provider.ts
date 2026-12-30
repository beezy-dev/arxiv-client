import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import type {
  CatalogueFacet,
  CatalogueSummary,
  DocumentMarkdownResponse,
  ItemFormat,
  LibraryItem,
  PaginatedLibraryResponse,
  UnifiedLibraryQuery,
} from '../types.ts';
import { chunkPageText, toCanonicalId } from '../chunker.ts';
import type { PassageStore } from '../passage-store.ts';
import {
  openSqliteDatabase,
  sanitizeFtsQuery,
  type SqliteDatabaseLike,
} from '../sqlite-core.mjs';
import {
  extractEpubDocument,
  extractPlainTextDocument,
} from './document-extractors.ts';

export const GUTENBERG_CATALOG_CSV_URL =
  'https://www.gutenberg.org/cache/epub/feeds/pg_catalog.csv';

/**
 * RFC-4180 CSV parser supporting quoted fields, escaped `""`, and multiline values.
 */
export function parseCsvRows(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}

function splitSemicolonList(raw: string): string[] {
  return raw
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
}

interface GutenbergRow {
  book_id: string;
  title: string;
  authors: string;
  language: string;
  issued: string;
  subjects: string;
  bookshelves: string;
  locc: string;
  type: string;
}

export class GutenbergProvider {
  readonly id = 'gutenberg' as const;
  readonly dbPath: string;
  readonly booksDir: string;
  readonly catalogDir: string;
  private readonly passageStore: PassageStore;
  private readonly db: SqliteDatabaseLike;

  constructor(options: {
    cacheDir: string;
    passageStore: PassageStore;
    localCsvPath?: string;
  }) {
    this.catalogDir = path.join(options.cacheDir, 'gutenberg');
    this.booksDir = path.join(this.catalogDir, 'books');
    this.dbPath = path.join(options.cacheDir, 'gutenberg-index.sqlite');
    this.passageStore = options.passageStore;

    mkdirSync(this.booksDir, { recursive: true });
    this.db = openSqliteDatabase(this.dbPath, { readOnly: false });
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS gutenberg_books (
        book_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        authors TEXT NOT NULL,
        language TEXT NOT NULL,
        issued TEXT NOT NULL,
        subjects TEXT NOT NULL,
        bookshelves TEXT NOT NULL,
        locc TEXT NOT NULL,
        type TEXT NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS gutenberg_books_fts USING fts5(
        book_id,
        title,
        authors,
        subjects,
        bookshelves,
        content='',
        tokenize='unicode61 remove_diacritics 2'
      );
      CREATE TABLE IF NOT EXISTS gutenberg_facets (
        kind TEXT NOT NULL,
        value TEXT NOT NULL,
        count INTEGER NOT NULL,
        PRIMARY KEY (kind, value)
      );
      CREATE INDEX IF NOT EXISTS idx_gutenberg_issued ON gutenberg_books(issued DESC);
      CREATE INDEX IF NOT EXISTS idx_gutenberg_language ON gutenberg_books(language);
    `);

    if (options.localCsvPath && existsSync(options.localCsvPath) && this.getTotalCount() === 0) {
      this.importCatalogCsvFile(options.localCsvPath);
    }
  }

  private isValidBookId(id: string): boolean {
    return /^\d+$/.test(id.trim());
  }

  private getLocalBookPath(bookId: string, format: 'epub' | 'txt'): string {
    return path.join(this.booksDir, `${bookId}.${format}`);
  }

  private getDownloadedFormats(bookId: string): ItemFormat[] {
    const out: ItemFormat[] = [];
    if (existsSync(this.getLocalBookPath(bookId, 'epub'))) out.push('epub');
    if (existsSync(this.getLocalBookPath(bookId, 'txt'))) out.push('txt');
    return out;
  }

  private getDownloadedCount(): number {
    if (!existsSync(this.booksDir)) return 0;
    const ids = new Set<string>();
    try {
      for (const entry of readdirSync(this.booksDir)) {
        const m = /^(\d+)\.(epub|txt)$/i.exec(entry);
        if (m) ids.add(m[1]);
      }
    } catch {
      return 0;
    }
    return ids.size;
  }

  private getTotalCount(): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM gutenberg_books')
      .get() as { cnt: number };
    return Number(row.cnt);
  }

  private rowToLibraryItem(row: GutenbergRow): LibraryItem {
    const dlFormats = this.getDownloadedFormats(row.book_id);
    const shelves = splitSemicolonList(row.bookshelves);
    const subjects = splitSemicolonList(row.subjects);
    const tags = Array.from(new Set([...shelves, ...subjects])).slice(0, 8);
    const preferredFormat: ItemFormat = dlFormats.includes('epub')
      ? 'epub'
      : dlFormats.includes('txt')
        ? 'txt'
        : 'epub';

    return {
      catalogueId: 'gutenberg',
      id: row.book_id,
      canonicalId: toCanonicalId('gutenberg', row.book_id),
      title: row.title,
      authors: row.authors || 'Unknown',
      summary: subjects.join('; ') || shelves.join('; ') || 'Public-domain Project Gutenberg edition.',
      tags,
      format: preferredFormat,
      availableFormats: ['epub', 'txt'],
      language: row.language || undefined,
      publishedDate: row.issued || undefined,
      downloaded: dlFormats.length > 0,
      externalUrl: `https://www.gutenberg.org/ebooks/${row.book_id}`,
      downloadUrl: `https://www.gutenberg.org/ebooks/${row.book_id}.epub3.images`,
      version: dlFormats[0] ?? 'epub',
      metadata: {
        bookshelves: shelves,
        subjects,
        locc: row.locc || undefined,
        downloadedFormats: dlFormats,
      },
    };
  }

  importCatalogCsvFile(csvPath: string): number {
    const buf = readFileSync(csvPath);
    const text =
      csvPath.toLowerCase().endsWith('.gz')
        ? gunzipSync(buf).toString('utf8')
        : buf.toString('utf8');
    return this.importCatalogCsvText(text);
  }

  importCatalogCsvText(csvText: string): number {
    const rows = parseCsvRows(csvText);
    if (rows.length < 2) return 0;

    const header = rows[0].map((h) => h.trim().toLowerCase());
    const idxOf = (names: string[]) =>
      header.findIndex((h) => names.includes(h));

    const idIdx = idxOf(['text#', 'id', 'book_id']);
    const typeIdx = idxOf(['type']);
    const issuedIdx = idxOf(['issued', 'date']);
    const titleIdx = idxOf(['title']);
    const langIdx = idxOf(['language', 'lang']);
    const authorsIdx = idxOf(['authors', 'author']);
    const subjectsIdx = idxOf(['subjects', 'subject']);
    const loccIdx = idxOf(['locc']);
    const shelvesIdx = idxOf(['bookshelves', 'bookshelf']);

    if (idIdx === -1 || titleIdx === -1) {
      throw new Error('Invalid Project Gutenberg CSV: missing Text# or Title columns.');
    }

    const shelfCounts = new Map<string, number>();
    const langCounts = new Map<string, number>();
    const seenBookIds = new Set<string>();
    let imported = 0;

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec('DELETE FROM gutenberg_books');
      this.db.exec('DELETE FROM gutenberg_facets');
      this.db.exec('DROP TABLE IF EXISTS gutenberg_books_fts');
      this.db.exec(`
        CREATE VIRTUAL TABLE gutenberg_books_fts USING fts5(
          book_id,
          title,
          authors,
          subjects,
          bookshelves,
          content='',
          tokenize='unicode61 remove_diacritics 2'
        )
      `);

      const insertBook = this.db.prepare(`
        INSERT OR REPLACE INTO gutenberg_books (
          book_id, title, authors, language, issued, subjects, bookshelves, locc, type
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insertFts = this.db.prepare(`
        INSERT INTO gutenberg_books_fts (rowid, book_id, title, authors, subjects, bookshelves)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      const insertFacet = this.db.prepare(
        'INSERT INTO gutenberg_facets (kind, value, count) VALUES (?, ?, ?)',
      );

      for (let i = 1; i < rows.length; i += 1) {
        const cols = rows[i];
        const bookId = (cols[idIdx] ?? '').trim();
        if (!this.isValidBookId(bookId)) continue;
        if (seenBookIds.has(bookId)) continue;
        const type = (cols[typeIdx] ?? 'Text').trim();
        if (type && type.toLowerCase() !== 'text') continue;

        const title = (cols[titleIdx] ?? '').replace(/\s+/g, ' ').trim();
        if (!title) continue;
        seenBookIds.add(bookId);
        const authors = (cols[authorsIdx] ?? '').replace(/\s+/g, ' ').trim();
        const language = (cols[langIdx] ?? '').trim().toLowerCase();
        const issued = (cols[issuedIdx] ?? '').trim();
        const subjects = (cols[subjectsIdx] ?? '').replace(/\s+/g, ' ').trim();
        const bookshelves = (cols[shelvesIdx] ?? '').replace(/\s+/g, ' ').trim();
        const locc = (cols[loccIdx] ?? '').trim();

        const res = insertBook.run(
          bookId,
          title,
          authors,
          language,
          issued,
          subjects,
          bookshelves,
          locc,
          type,
        );
        const rowid = Number(res.lastInsertRowid);
        insertFts.run(rowid, bookId, title, authors, subjects, bookshelves);

        for (const shelf of splitSemicolonList(bookshelves)) {
          shelfCounts.set(shelf, (shelfCounts.get(shelf) ?? 0) + 1);
        }
        if (language) {
          for (const lang of splitSemicolonList(language)) {
            langCounts.set(lang, (langCounts.get(lang) ?? 0) + 1);
          }
        }
        imported += 1;
      }

      for (const [value, count] of shelfCounts.entries()) {
        insertFacet.run('bookshelf', value, count);
      }
      for (const [value, count] of langCounts.entries()) {
        insertFacet.run('language', value, count);
      }

      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    }

    return imported;
  }

  async syncCatalog(
    options: { localCsvPath?: string; fetchImpl?: typeof fetch } = {},
  ): Promise<{ imported: number; summary: CatalogueSummary }> {
    if (options.localCsvPath) {
      const imported = this.importCatalogCsvFile(options.localCsvPath);
      return { imported, summary: this.getSummary() };
    }

    const fetchImpl = options.fetchImpl ?? fetch;
    const response = await fetchImpl(GUTENBERG_CATALOG_CSV_URL, {
      headers: { 'User-Agent': 'talamasca-library/0.1 (local catalogue client)' },
    });
    if (!response.ok) {
      throw new Error(`Failed to download Gutenberg catalog CSV: HTTP ${response.status}`);
    }
    const text = await response.text();
    mkdirSync(this.catalogDir, { recursive: true });
    const targetPath = path.join(this.catalogDir, 'pg_catalog.csv');
    const tmpPath = `${targetPath}.tmp-${Date.now()}`;
    await writeFile(tmpPath, text, 'utf8');
    await rename(tmpPath, targetPath);

    const imported = this.importCatalogCsvText(text);
    return { imported, summary: this.getSummary() };
  }

  private async indexLocalBookFile(
    bookId: string,
    format: 'epub' | 'txt',
    filePath: string,
  ): Promise<void> {
    const buffer = new Uint8Array(await readFile(filePath));
    const fileHash = createHash('sha256').update(buffer).digest('hex');
    const row = this.getBookRow(bookId);
    const fallbackTitle = row?.title ?? `Project Gutenberg #${bookId}`;

    const extracted =
      format === 'epub'
        ? extractEpubDocument(buffer)
        : extractPlainTextDocument(Buffer.from(buffer).toString('utf8'), fallbackTitle);

    this.passageStore.upsertIndexedDocument({
      catalogueId: 'gutenberg',
      itemId: bookId,
      version: format,
      format,
      fileHash,
      pages: extracted.pages.map((p) => ({
        pageNum: p.pageNum,
        markdown: p.markdown,
        charCount: p.charCount,
        hasImages: false,
        chunks: chunkPageText(p.text),
      })),
    });
  }

  async downloadBook(
    bookId: string,
    format: 'epub' | 'txt' = 'epub',
    fetchImpl: typeof fetch = fetch,
  ): Promise<{ id: string; format: 'epub' | 'txt'; sizeBytes: number; relativePath: string }> {
    const cleanId = bookId.trim();
    if (!this.isValidBookId(cleanId)) {
      throw new Error(`Invalid Project Gutenberg book ID: ${bookId}`);
    }

    const candidates =
      format === 'epub'
        ? [
            `https://www.gutenberg.org/ebooks/${cleanId}.epub3.images`,
            `https://www.gutenberg.org/ebooks/${cleanId}.epub.noimages`,
          ]
        : [
            `https://www.gutenberg.org/cache/epub/${cleanId}/pg${cleanId}.txt`,
            `https://www.gutenberg.org/files/${cleanId}/${cleanId}-0.txt`,
          ];

    let downloaded: Uint8Array | null = null;
    const errors: string[] = [];

    for (const url of candidates) {
      try {
        const res = await fetchImpl(url, {
          headers: { 'User-Agent': 'talamasca-library/0.1 (local catalogue client)' },
          redirect: 'follow',
        });
        if (!res.ok) {
          errors.push(`${url}: HTTP ${res.status}`);
          continue;
        }
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (bytes.byteLength === 0) {
          errors.push(`${url}: empty response`);
          continue;
        }
        downloaded = bytes;
        break;
      } catch (err) {
        errors.push(`${url}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (!downloaded) {
      throw new Error(`Unable to download Gutenberg book ${cleanId} (${errors.join('; ')})`);
    }

    await mkdir(this.booksDir, { recursive: true });
    const targetPath = this.getLocalBookPath(cleanId, format);
    const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}`;
    await writeFile(tmpPath, downloaded);
    await rename(tmpPath, targetPath);

    await this.indexLocalBookFile(cleanId, format, targetPath);

    return {
      id: cleanId,
      format,
      sizeBytes: statSync(targetPath).size,
      relativePath: `gutenberg/books/${cleanId}.${format}`,
    };
  }

  async getBookContent(
    bookId: string,
    preferredFormat?: string,
  ): Promise<DocumentMarkdownResponse | null> {
    const cleanId = bookId.trim();
    if (!this.isValidBookId(cleanId)) {
      throw new Error(`Invalid Project Gutenberg book ID: ${bookId}`);
    }

    const formats: Array<'epub' | 'txt'> =
      preferredFormat === 'txt'
        ? ['txt', 'epub']
        : preferredFormat === 'epub'
          ? ['epub', 'txt']
          : ['epub', 'txt'];

    for (const fmt of formats) {
      const existing = this.passageStore.getDocumentMarkdown('gutenberg', cleanId, fmt);
      if (existing) return existing;
      const localPath = this.getLocalBookPath(cleanId, fmt);
      if (existsSync(localPath)) {
        await this.indexLocalBookFile(cleanId, fmt, localPath);
        return this.passageStore.getDocumentMarkdown('gutenberg', cleanId, fmt);
      }
    }

    return null;
  }

  private getBookRow(bookId: string): GutenbergRow | null {
    const row = this.db
      .prepare('SELECT * FROM gutenberg_books WHERE book_id = ?')
      .get(bookId);
    return (row as GutenbergRow | undefined) ?? null;
  }

  getSummary(): CatalogueSummary {
    const count = this.getTotalCount();
    return {
      id: 'gutenberg',
      name: 'Project Gutenberg',
      description: 'Public-domain books from pg_catalog.csv with on-demand EPUB & plain text downloads.',
      enabled: true,
      itemCount: count,
      downloadedCount: this.getDownloadedCount(),
      status: count > 0 ? 'ready' : 'empty',
    };
  }

  getFacets(limit = 40): CatalogueFacet[] {
    const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
    const rows = this.db
      .prepare(
        `SELECT value, count FROM gutenberg_facets
         WHERE kind = 'bookshelf'
         ORDER BY count DESC, value ASC
         LIMIT ?`,
      )
      .all(safeLimit) as Array<{ value: string; count: number }>;
    return rows.map((r) => ({
      value: r.value,
      label: r.value,
      count: Number(r.count),
    }));
  }

  queryItems(query: UnifiedLibraryQuery): PaginatedLibraryResponse {
    const start = Date.now();
    const page = Math.max(1, Math.floor(query.page ?? 1));
    const pageSize = Math.min(100, Math.max(1, Math.floor(query.pageSize ?? 20)));
    const offset =
      typeof query.offset === 'number' && query.offset >= 0
        ? Math.floor(query.offset)
        : (page - 1) * pageSize;

    if (
      query.formats &&
      query.formats.length > 0 &&
      !query.formats.some((f) => f === 'epub' || f === 'txt')
    ) {
      return { items: [], page, pageSize, total: 0, hasMore: false, queryTimeMs: 0 };
    }

    const baseFts = sanitizeFtsQuery(query.q ?? '', 'all');
    const authorFts = sanitizeFtsQuery(query.author ?? '', 'authors');
    const titleFts = sanitizeFtsQuery(query.title ?? '', 'title');
    const ftsMatch = [baseFts, authorFts, titleFts].filter(Boolean).join(' AND ');

    const joins: string[] = [];
    const where: string[] = [];
    const params: unknown[] = [];

    if (ftsMatch) {
      joins.push('INNER JOIN gutenberg_books_fts ON gutenberg_books_fts.rowid = gutenberg_books.rowid');
      where.push('gutenberg_books_fts MATCH ?');
      params.push(ftsMatch);
    }
    const escapeLike = (v: string) => v.replace(/[\\%_]/g, '\\$&');
    const nonFtsWhere: string[] = [];
    const nonFtsParams: unknown[] = [];

    if (query.facet?.trim()) {
      const escaped = escapeLike(query.facet.trim());
      where.push("gutenberg_books.bookshelves LIKE ? ESCAPE '\\'");
      params.push(`%${escaped}%`);
      nonFtsWhere.push("gutenberg_books.bookshelves LIKE ? ESCAPE '\\'");
      nonFtsParams.push(`%${escaped}%`);
    }
    if (query.language?.trim()) {
      const escaped = escapeLike(query.language.trim().toLowerCase());
      where.push("gutenberg_books.language LIKE ? ESCAPE '\\'");
      params.push(`%${escaped}%`);
      nonFtsWhere.push("gutenberg_books.language LIKE ? ESCAPE '\\'");
      nonFtsParams.push(`%${escaped}%`);
    }
    if (query.yearMonth?.trim()) {
      const ym = query.yearMonth.trim();
      const iso = /^(\d{4})-(\d{2})$/.exec(ym);
      const yymm = /^(\d{2})(\d{2})$/.exec(ym);
      let prefix: string | null = null;
      if (iso) {
        prefix = `${iso[1]}-${iso[2]}`;
      } else if (yymm) {
        const yyyy = Number(yymm[1]) >= 90 ? `19${yymm[1]}` : `20${yymm[1]}`;
        prefix = `${yyyy}-${yymm[2]}`;
      }
      if (prefix) {
        where.push('gutenberg_books.issued LIKE ?');
        params.push(`${prefix}%`);
        nonFtsWhere.push('gutenberg_books.issued LIKE ?');
        nonFtsParams.push(`${prefix}%`);
      }
    }
    if (query.publishedAfter?.trim()) {
      const bound = query.publishedAfter.trim().slice(0, 10);
      where.push('gutenberg_books.issued >= ?');
      params.push(bound);
      nonFtsWhere.push('gutenberg_books.issued >= ?');
      nonFtsParams.push(bound);
    }
    if (query.publishedBefore?.trim()) {
      const bound = query.publishedBefore.trim().slice(0, 10);
      where.push('gutenberg_books.issued <= ?');
      params.push(bound);
      nonFtsWhere.push('gutenberg_books.issued <= ?');
      nonFtsParams.push(bound);
    }
    if (query.downloadedOnly || query.excludeDownloaded) {
      const dlIds: string[] = [];
      const allowedFormats =
        query.formats && query.formats.length > 0
          ? new Set(query.formats.filter((f) => f === 'epub' || f === 'txt'))
          : null;
      try {
        for (const entry of readdirSync(this.booksDir)) {
          const m = /^(\d+)\.(epub|txt)$/i.exec(entry);
          if (!m) continue;
          const fmt = m[2].toLowerCase() as 'epub' | 'txt';
          if (query.downloadedOnly && allowedFormats && !allowedFormats.has(fmt)) {
            continue;
          }
          if (!dlIds.includes(m[1])) dlIds.push(m[1]);
        }
      } catch {
        // ignore
      }
      if (query.downloadedOnly) {
        if (dlIds.length === 0) {
          return { items: [], page, pageSize, total: 0, hasMore: false, queryTimeMs: Date.now() - start };
        }
        where.push('gutenberg_books.book_id IN (SELECT value FROM json_each(?))');
        params.push(JSON.stringify(dlIds));
        nonFtsWhere.push('gutenberg_books.book_id IN (SELECT value FROM json_each(?))');
        nonFtsParams.push(JSON.stringify(dlIds));
      } else if (dlIds.length > 0) {
        where.push('gutenberg_books.book_id NOT IN (SELECT value FROM json_each(?))');
        params.push(JSON.stringify(dlIds));
        nonFtsWhere.push('gutenberg_books.book_id NOT IN (SELECT value FROM json_each(?))');
        nonFtsParams.push(JSON.stringify(dlIds));
      }
    }

    const fromClause = `FROM gutenberg_books ${joins.join(' ')}`;
    const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const orderBy = ftsMatch
      ? 'ORDER BY bm25(gutenberg_books_fts)'
      : query.sort === 'oldest'
        ? 'ORDER BY gutenberg_books.issued ASC, gutenberg_books.book_id ASC'
        : 'ORDER BY gutenberg_books.issued DESC, CAST(gutenberg_books.book_id AS INTEGER) ASC';

    if (query.q?.trim()) {
      const metaRows = this.db
        .prepare(`SELECT gutenberg_books.* ${fromClause} ${whereClause} ${orderBy} LIMIT 500`)
        .all(...params) as GutenbergRow[];
      const seenIds = new Set(metaRows.map((r) => r.book_id));
      const passageHits = this.passageStore.searchPassages({
        q: query.q,
        catalogueId: 'gutenberg',
        limit: 100,
      });
      const extraIds = Array.from(new Set(passageHits.items.map((p) => p.itemId))).filter(
        (id) => !seenIds.has(id),
      );
      const combinedRows = [...metaRows];
      if (extraIds.length > 0) {
        const extraWhere = [
          'gutenberg_books.book_id IN (SELECT value FROM json_each(?))',
          ...nonFtsWhere,
        ];
        const extraRows = this.db
          .prepare(
            `SELECT gutenberg_books.* FROM gutenberg_books WHERE ${extraWhere.join(' AND ')}`,
          )
          .all(JSON.stringify(extraIds), ...nonFtsParams) as GutenbergRow[];
        const rowById = new Map(extraRows.map((r) => [r.book_id, r]));
        for (const id of extraIds) {
          const row = rowById.get(id);
          if (row) combinedRows.push(row);
        }
      }
      if (query.sort === 'oldest') {
        combinedRows.sort((a, b) => a.issued.localeCompare(b.issued));
      } else if (query.sort === 'newest') {
        combinedRows.sort((a, b) => b.issued.localeCompare(a.issued));
      }
      const total = combinedRows.length;
      const sliced = combinedRows.slice(offset, offset + pageSize);
      const items = sliced.map((row) => this.rowToLibraryItem(row));
      return {
        items,
        page,
        pageSize,
        total,
        hasMore: offset + items.length < total,
        queryTimeMs: Date.now() - start,
      };
    }

    const total = Number(
      (
        this.db
          .prepare(`SELECT COUNT(*) AS cnt ${fromClause} ${whereClause}`)
          .get(...params) as { cnt: number }
      ).cnt,
    );

    const rows = this.db
      .prepare(`SELECT gutenberg_books.* ${fromClause} ${whereClause} ${orderBy} LIMIT ? OFFSET ?`)
      .all(...params, pageSize, offset) as GutenbergRow[];

    const items = rows.map((row) => this.rowToLibraryItem(row));
    return {
      items,
      page,
      pageSize,
      total,
      hasMore: offset + items.length < total,
      queryTimeMs: Date.now() - start,
    };
  }

  getItem(id: string): LibraryItem | null {
    const row = this.getBookRow(id);
    return row ? this.rowToLibraryItem(row) : null;
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // ignore close errors
    }
  }
}
