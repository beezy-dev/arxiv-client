import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
  type Stats,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  CatalogueFacet,
  CatalogueSummary,
  DocumentMarkdownResponse,
  ItemFormat,
  LibraryItem,
  PaginatedLibraryResponse,
  PersonalSourceConfig,
  UnifiedLibraryQuery,
} from '../types.ts';
import { chunkPageText, toCanonicalId } from '../chunker.ts';
import type { PassageStore } from '../passage-store.ts';
import { extractPdfBufferPages } from '../pdf-reader-server.ts';
import {
  openSqliteDatabase,
  sanitizeFtsQuery,
  type SqliteDatabaseLike,
} from '../sqlite-core.mjs';
import {
  extractEpubDocument,
  extractHtmlDocument,
  extractMarkdownDocument,
  extractPlainTextDocument,
} from './document-extractors.ts';

const EXTENSION_FORMAT_MAP = new Map<string, ItemFormat>([
  ['.pdf', 'pdf'],
  ['.epub', 'epub'],
  ['.md', 'md'],
  ['.markdown', 'md'],
  ['.txt', 'txt'],
  ['.html', 'html'],
  ['.htm', 'html'],
]);

const SKIP_DIRS = new Set(['.git', 'node_modules', '.arxiv-cache', '.talamasca-cache', 'dist', 'dist-bin']);

interface PersonalFileRow {
  item_id: string;
  source_id: string;
  rel_path: string;
  abs_path: string;
  title: string;
  authors: string;
  summary: string;
  tags: string;
  format: ItemFormat;
  language: string;
  file_hash: string;
  size_bytes: number;
  mtime_ms: number;
  updated_date: string;
}

export interface PersonalScanResult {
  scanned: number;
  indexed: number;
  removed: number;
  summary: CatalogueSummary;
}

export class PersonalProvider {
  readonly id = 'personal' as const;
  readonly dbPath: string;
  readonly configPath: string;
  private readonly passageStore: PassageStore;
  private readonly db: SqliteDatabaseLike;
  private sources: PersonalSourceConfig[] = [];

  constructor(options: {
    cacheDir: string;
    passageStore: PassageStore;
    initialDirs?: string[];
  }) {
    this.configPath = path.join(options.cacheDir, 'personal-sources.json');
    this.dbPath = path.join(options.cacheDir, 'personal-index.sqlite');
    this.passageStore = options.passageStore;

    mkdirSync(options.cacheDir, { recursive: true });
    this.sources = this.loadSources();

    this.db = openSqliteDatabase(this.dbPath, { readOnly: false });
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS personal_files (
        item_id TEXT PRIMARY KEY,
        source_id TEXT NOT NULL,
        rel_path TEXT NOT NULL,
        abs_path TEXT NOT NULL,
        title TEXT NOT NULL,
        authors TEXT NOT NULL,
        summary TEXT NOT NULL,
        tags TEXT NOT NULL,
        format TEXT NOT NULL,
        language TEXT NOT NULL,
        file_hash TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        mtime_ms INTEGER NOT NULL,
        updated_date TEXT NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS personal_files_fts USING fts5(
        item_id,
        title,
        authors,
        summary,
        tags,
        content='',
        tokenize='unicode61 remove_diacritics 2'
      );
      CREATE INDEX IF NOT EXISTS idx_personal_source ON personal_files(source_id);
      CREATE INDEX IF NOT EXISTS idx_personal_format ON personal_files(format);
      CREATE INDEX IF NOT EXISTS idx_personal_updated ON personal_files(updated_date DESC);
    `);

    if (options.initialDirs && options.initialDirs.length > 0) {
      for (const dir of options.initialDirs) {
        const resolved = path.resolve(dir);
        if (existsSync(resolved) && !this.sources.some((s) => path.resolve(s.path) === resolved)) {
          this.sources.push({
            id: this.makeSourceId(resolved),
            name: path.basename(resolved) || resolved,
            path: resolved,
            addedAt: new Date().toISOString(),
          });
        }
      }
      this.saveSources();
    }
  }

  private loadSources(): PersonalSourceConfig[] {
    if (!existsSync(this.configPath)) return [];
    try {
      const parsed = JSON.parse(readFileSync(this.configPath, 'utf8'));
      return Array.isArray(parsed) ? (parsed as PersonalSourceConfig[]) : [];
    } catch {
      return [];
    }
  }

  private saveSources(): void {
    writeFileSync(this.configPath, JSON.stringify(this.sources, null, 2), 'utf8');
  }

  private makeSourceId(resolvedPath: string): string {
    const hash = createHash('sha256').update(resolvedPath).digest('hex').slice(0, 8);
    const slug = (path.basename(resolvedPath) || 'folder')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 20);
    return `${slug || 'src'}-${hash}`;
  }

  listSources(): PersonalSourceConfig[] {
    return [...this.sources];
  }

  async addSource(dirPath: string, name?: string): Promise<{ source: PersonalSourceConfig; scan: PersonalScanResult }> {
    const resolved = path.resolve(dirPath.trim());
    if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
      throw new Error(`Personal library directory not found: ${dirPath}`);
    }
    let source = this.sources.find((s) => path.resolve(s.path) === resolved);
    if (!source) {
      source = {
        id: this.makeSourceId(resolved),
        name: name?.trim() || path.basename(resolved) || resolved,
        path: resolved,
        addedAt: new Date().toISOString(),
      };
      this.sources.push(source);
      this.saveSources();
    }
    const scan = await this.scanSources();
    return { source, scan };
  }

  removeSource(sourceId: string): boolean {
    const idx = this.sources.findIndex((s) => s.id === sourceId);
    if (idx === -1) return false;

    this.sources.splice(idx, 1);
    this.saveSources();

    const rows = this.db
      .prepare('SELECT rowid, item_id, title, authors, summary, tags FROM personal_files WHERE source_id = ?')
      .all(sourceId) as Array<{
      rowid: number | bigint;
      item_id: string;
      title: string;
      authors: string;
      summary: string;
      tags: string;
    }>;

    const deleteFts = this.db.prepare(
      "INSERT INTO personal_files_fts(personal_files_fts, rowid, item_id, title, authors, summary, tags) VALUES('delete', ?, ?, ?, ?, ?, ?)",
    );
    const deleteRow = this.db.prepare('DELETE FROM personal_files WHERE item_id = ?');

    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const row of rows) {
        deleteFts.run(
          Number(row.rowid),
          row.item_id,
          row.title,
          row.authors,
          row.summary,
          row.tags,
        );
        deleteRow.run(row.item_id);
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

    for (const row of rows) {
      this.passageStore.deleteDocument('personal', row.item_id);
    }

    return true;
  }

  private walkSource(rootDir: string, currentDir: string, out: string[]): void {
    let entries;
    try {
      entries = readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name.includes('.tmp-')) continue;
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) {
          this.walkSource(rootDir, fullPath, out);
        }
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (EXTENSION_FORMAT_MAP.has(ext)) {
          out.push(fullPath);
        }
      }
    }
  }

  private async indexFile(
    source: PersonalSourceConfig,
    absPath: string,
    stats: Stats,
  ): Promise<boolean> {
    const ext = path.extname(absPath).toLowerCase();
    const format = EXTENSION_FORMAT_MAP.get(ext);
    if (!format) return false;

    const relPath = path.relative(source.path, absPath).split(path.sep).join('/');
    const itemId = `${source.id}/${relPath}`;
    const mtimeMs = Math.floor(stats.mtimeMs);
    const existing = this.db
      .prepare('SELECT rowid, file_hash, size_bytes, mtime_ms, title, authors, summary, tags FROM personal_files WHERE item_id = ?')
      .get(itemId) as
      | {
          rowid: number | bigint;
          file_hash: string;
          size_bytes: number;
          mtime_ms: number;
          title: string;
          authors: string;
          summary: string;
          tags: string;
        }
      | undefined;

    if (existing && existing.size_bytes === stats.size && existing.mtime_ms === mtimeMs) {
      return false;
    }

    const rawBytes = new Uint8Array(await readFile(absPath));
    const fileHash = createHash('sha256').update(rawBytes).digest('hex');
    const fallbackTitle = path.basename(absPath, ext);

    let title = fallbackTitle;
    let authors = source.name;
    let language = '';
    let tags: string[] = [];
    let summary = '';
    let pages: Array<{ pageNum: number; markdown: string; charCount: number; hasImages: boolean; text: string }> = [];

    if (format === 'pdf') {
      const pdf = await extractPdfBufferPages(rawBytes, {
        id: itemId,
        version: 'v1',
        yieldBetweenPages: true,
      });
      pages = pdf.pages;
      summary = (pages[0]?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 260);
    } else if (format === 'epub') {
      const doc = extractEpubDocument(rawBytes);
      title = doc.title || fallbackTitle;
      authors = doc.authors || source.name;
      language = doc.language ?? '';
      tags = doc.tags;
      pages = doc.pages.map((p) => ({
        pageNum: p.pageNum,
        markdown: p.markdown,
        charCount: p.charCount,
        hasImages: false,
        text: p.text,
      }));
      summary = (pages[0]?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 260);
    } else {
      const text = Buffer.from(rawBytes).toString('utf8');
      const doc =
        format === 'md'
          ? extractMarkdownDocument(text, fallbackTitle)
          : format === 'html'
            ? extractHtmlDocument(text, fallbackTitle)
            : extractPlainTextDocument(text, fallbackTitle);
      title = doc.title || fallbackTitle;
      authors = doc.authors && doc.authors !== 'Unknown' ? doc.authors : source.name;
      language = doc.language ?? '';
      tags = doc.tags;
      pages = doc.pages.map((p) => ({
        pageNum: p.pageNum,
        markdown: p.markdown,
        charCount: p.charCount,
        hasImages: false,
        text: p.text,
      }));
      summary = (pages[0]?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 260);
    }

    const updatedDate = new Date(stats.mtimeMs).toISOString().slice(0, 10);
    const tagsJoined = tags.join(', ');

    if (existing) {
      this.db
        .prepare(
          "INSERT INTO personal_files_fts(personal_files_fts, rowid, item_id, title, authors, summary, tags) VALUES('delete', ?, ?, ?, ?, ?, ?)",
        )
        .run(
          Number(existing.rowid),
          itemId,
          existing.title,
          existing.authors,
          existing.summary,
          existing.tags,
        );
      this.db.prepare('DELETE FROM personal_files WHERE item_id = ?').run(itemId);
    }

    const res = this.db
      .prepare(
        `INSERT INTO personal_files (
          item_id, source_id, rel_path, abs_path, title, authors, summary, tags,
          format, language, file_hash, size_bytes, mtime_ms, updated_date
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        itemId,
        source.id,
        relPath,
        absPath,
        title,
        authors,
        summary,
        tagsJoined,
        format,
        language,
        fileHash,
        stats.size,
        mtimeMs,
        updatedDate,
      );
    const rowid = Number(res.lastInsertRowid);
    this.db
      .prepare(
        `INSERT INTO personal_files_fts (rowid, item_id, title, authors, summary, tags)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(rowid, itemId, title, authors, summary, tagsJoined);

    this.passageStore.upsertIndexedDocument({
      catalogueId: 'personal',
      itemId,
      version: 'v1',
      format,
      fileHash,
      pages: pages.map((p) => ({
        pageNum: p.pageNum,
        markdown: p.markdown,
        charCount: p.charCount,
        hasImages: p.hasImages,
        chunks: chunkPageText(p.text),
      })),
    });

    return true;
  }

  async scanSources(): Promise<PersonalScanResult> {
    let scanned = 0;
    let indexed = 0;
    let removed = 0;
    const seenIds = new Set<string>();

    for (const source of this.sources) {
      if (!existsSync(source.path)) continue;
      const files: string[] = [];
      this.walkSource(source.path, source.path, files);

      for (const absPath of files) {
        scanned += 1;
        const relPath = path.relative(source.path, absPath).split(path.sep).join('/');
        const itemId = `${source.id}/${relPath}`;
        seenIds.add(itemId);
        try {
          const stats = statSync(absPath);
          const didIndex = await this.indexFile(source, absPath, stats);
          if (didIndex) indexed += 1;
        } catch {
          // Skip unreadable files without halting scan
        }
      }
    }

    const storedRows = this.db
      .prepare('SELECT rowid, item_id, title, authors, summary, tags FROM personal_files')
      .all() as Array<{
      rowid: number | bigint;
      item_id: string;
      title: string;
      authors: string;
      summary: string;
      tags: string;
    }>;

    const staleRows = storedRows.filter((row) => !seenIds.has(row.item_id));
    if (staleRows.length > 0) {
      const deleteFts = this.db.prepare(
        "INSERT INTO personal_files_fts(personal_files_fts, rowid, item_id, title, authors, summary, tags) VALUES('delete', ?, ?, ?, ?, ?, ?)",
      );
      const deleteRow = this.db.prepare('DELETE FROM personal_files WHERE item_id = ?');
      this.db.exec('BEGIN IMMEDIATE');
      try {
        for (const row of staleRows) {
          deleteFts.run(
            Number(row.rowid),
            row.item_id,
            row.title,
            row.authors,
            row.summary,
            row.tags,
          );
          deleteRow.run(row.item_id);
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
      for (const row of staleRows) {
        this.passageStore.deleteDocument('personal', row.item_id);
        removed += 1;
      }
    }

    return { scanned, indexed, removed, summary: this.getSummary() };
  }

  private resolveSafeFilePath(itemId: string): { absPath: string; format: ItemFormat } | null {
    if (!itemId || itemId.includes('..') || itemId.includes('\0') || itemId.includes('\\')) {
      throw new Error(`Invalid personal item ID: ${itemId}`);
    }
    const row = this.db
      .prepare('SELECT source_id, abs_path, format FROM personal_files WHERE item_id = ?')
      .get(itemId) as { source_id: string; abs_path: string; format: ItemFormat } | undefined;
    if (!row) return null;

    const source = this.sources.find((s) => s.id === row.source_id);
    if (!source) return null;

    const root = path.resolve(source.path);
    const resolved = path.resolve(row.abs_path);
    if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
      throw new Error(`Path escapes configured source root: ${itemId}`);
    }
    if (!existsSync(resolved)) return null;
    const realRoot = realpathSync(root);
    const realTarget = realpathSync(resolved);
    if (realTarget !== realRoot && !realTarget.startsWith(`${realRoot}${path.sep}`)) {
      throw new Error(`Path escapes configured source root: ${itemId}`);
    }
    return { absPath: realTarget, format: row.format };
  }

  async readRawFile(itemId: string): Promise<{ buffer: Uint8Array; format: ItemFormat; fileName: string } | null> {
    const resolved = this.resolveSafeFilePath(itemId);
    if (!resolved) return null;
    const buffer = new Uint8Array(await readFile(resolved.absPath));
    return {
      buffer,
      format: resolved.format,
      fileName: path.basename(resolved.absPath),
    };
  }

  async getItemContent(itemId: string): Promise<DocumentMarkdownResponse | null> {
    const resolved = this.resolveSafeFilePath(itemId);
    if (!resolved) return null;
    const existing = this.passageStore.getDocumentMarkdown('personal', itemId, 'v1');
    if (existing) return existing;

    const row = this.db
      .prepare('SELECT source_id FROM personal_files WHERE item_id = ?')
      .get(itemId) as { source_id: string } | undefined;
    const source = row ? this.sources.find((s) => s.id === row.source_id) : undefined;
    if (!source) return null;

    await this.indexFile(source, resolved.absPath, statSync(resolved.absPath));
    return this.passageStore.getDocumentMarkdown('personal', itemId, 'v1');
  }

  private rowToLibraryItem(row: PersonalFileRow): LibraryItem {
    const source = this.sources.find((s) => s.id === row.source_id);
    const tags = row.tags
      ? row.tags.split(',').map((t) => t.trim()).filter(Boolean)
      : [];
    return {
      catalogueId: 'personal',
      id: row.item_id,
      canonicalId: toCanonicalId('personal', row.item_id),
      title: row.title,
      authors: row.authors,
      summary: row.summary || `Local ${row.format.toUpperCase()} document in ${source?.name ?? row.source_id}.`,
      tags: tags.length > 0 ? tags : [source?.name ?? row.source_id],
      format: row.format,
      availableFormats: [row.format],
      language: row.language || undefined,
      publishedDate: row.updated_date,
      updatedDate: row.updated_date,
      downloaded: true,
      localPath: row.rel_path,
      version: 'v1',
      metadata: {
        sourceId: row.source_id,
        sourceName: source?.name ?? row.source_id,
        sizeBytes: row.size_bytes,
      },
    };
  }

  getSummary(): CatalogueSummary {
    const count = Number(
      (
        this.db.prepare('SELECT COUNT(*) AS cnt FROM personal_files').get() as {
          cnt: number;
        }
      ).cnt,
    );
    return {
      id: 'personal',
      name: 'Personal Library',
      description: 'Local folders of PDF, EPUB, Markdown, TXT, and HTML files — indexed privately on device.',
      enabled: true,
      itemCount: count,
      downloadedCount: count,
      status: count > 0 ? 'ready' : 'empty',
    };
  }

  getFacets(limit = 40): CatalogueFacet[] {
    const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
    const rows = this.db
      .prepare(
        `SELECT format AS value, COUNT(*) AS count
         FROM personal_files
         GROUP BY format
         ORDER BY count DESC, format ASC
         LIMIT ?`,
      )
      .all(safeLimit) as Array<{ value: string; count: number }>;
    return rows.map((r) => ({
      value: r.value,
      label: r.value.toUpperCase(),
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

    if (query.excludeDownloaded) {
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
      joins.push('INNER JOIN personal_files_fts ON personal_files_fts.rowid = personal_files.rowid');
      where.push('personal_files_fts MATCH ?');
      params.push(ftsMatch);
    }
    if (query.formats && query.formats.length > 0) {
      where.push('personal_files.format IN (SELECT value FROM json_each(?))');
      params.push(JSON.stringify(query.formats));
    }
    if (query.facet?.trim()) {
      const f = query.facet.trim();
      where.push('(personal_files.format = ? OR personal_files.source_id = ? OR personal_files.tags LIKE ?)');
      params.push(f.toLowerCase(), f, `%${f}%`);
    }
    if (query.language?.trim()) {
      where.push('personal_files.language LIKE ?');
      params.push(`%${query.language.trim().toLowerCase()}%`);
    }

    if (query.yearMonth?.trim()) {
      const ym = query.yearMonth.trim();
      const iso = /^(\d{4})-(\d{2})$/.exec(ym);
      const yymm = /^(\d{2})(\d{2})$/.exec(ym);
      if (iso) {
        where.push('personal_files.updated_date LIKE ?');
        params.push(`${iso[1]}-${iso[2]}%`);
      } else if (yymm) {
        const yyyy = Number(yymm[1]) >= 90 ? `19${yymm[1]}` : `20${yymm[1]}`;
        where.push('personal_files.updated_date LIKE ?');
        params.push(`${yyyy}-${yymm[2]}%`);
      }
    }
    if (query.publishedAfter?.trim()) {
      where.push('personal_files.updated_date >= ?');
      params.push(query.publishedAfter.trim().slice(0, 10));
    }
    if (query.publishedBefore?.trim()) {
      where.push('personal_files.updated_date <= ?');
      params.push(query.publishedBefore.trim().slice(0, 10));
    }

    const escapeLike = (v: string) => v.replace(/[\\%_]/g, '\\$&');
    const nonFtsWhere: string[] = [];
    const nonFtsParams: unknown[] = [];
    if (query.formats && query.formats.length > 0) {
      nonFtsWhere.push('personal_files.format IN (SELECT value FROM json_each(?))');
      nonFtsParams.push(JSON.stringify(query.formats));
    }
    if (query.facet?.trim()) {
      const f = query.facet.trim();
      nonFtsWhere.push("(personal_files.format = ? OR personal_files.source_id = ? OR personal_files.tags LIKE ? ESCAPE '\\')");
      nonFtsParams.push(f.toLowerCase(), f, `%${escapeLike(f)}%`);
    }
    if (query.language?.trim()) {
      nonFtsWhere.push("personal_files.language LIKE ? ESCAPE '\\'");
      nonFtsParams.push(`%${escapeLike(query.language.trim().toLowerCase())}%`);
    }
    if (query.yearMonth?.trim()) {
      const ym = query.yearMonth.trim();
      const iso = /^(\d{4})-(\d{2})$/.exec(ym);
      const yymm = /^(\d{2})(\d{2})$/.exec(ym);
      if (iso) {
        nonFtsWhere.push('personal_files.updated_date LIKE ?');
        nonFtsParams.push(`${iso[1]}-${iso[2]}%`);
      } else if (yymm) {
        const yyyy = Number(yymm[1]) >= 90 ? `19${yymm[1]}` : `20${yymm[1]}`;
        nonFtsWhere.push('personal_files.updated_date LIKE ?');
        nonFtsParams.push(`${yyyy}-${yymm[2]}%`);
      }
    }
    if (query.publishedAfter?.trim()) {
      nonFtsWhere.push('personal_files.updated_date >= ?');
      nonFtsParams.push(query.publishedAfter.trim().slice(0, 10));
    }
    if (query.publishedBefore?.trim()) {
      nonFtsWhere.push('personal_files.updated_date <= ?');
      nonFtsParams.push(query.publishedBefore.trim().slice(0, 10));
    }

    const fromClause = `FROM personal_files ${joins.join(' ')}`;
    const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const orderBy = ftsMatch
      ? 'ORDER BY bm25(personal_files_fts)'
      : query.sort === 'oldest'
        ? 'ORDER BY personal_files.updated_date ASC, personal_files.title ASC'
        : 'ORDER BY personal_files.updated_date DESC, personal_files.title ASC';

    if (query.q?.trim()) {
      const metaRows = this.db
        .prepare(`SELECT personal_files.* ${fromClause} ${whereClause} ${orderBy} LIMIT 500`)
        .all(...params) as PersonalFileRow[];
      const seenIds = new Set(metaRows.map((r) => r.item_id));
      const passageHits = this.passageStore.searchPassages({
        q: query.q,
        catalogueId: 'personal',
        limit: 100,
      });
      const extraIds = Array.from(new Set(passageHits.items.map((p) => p.itemId))).filter(
        (id) => !seenIds.has(id),
      );
      const combinedRows = [...metaRows];
      if (extraIds.length > 0) {
        const extraWhere = [
          'personal_files.item_id IN (SELECT value FROM json_each(?))',
          ...nonFtsWhere,
        ];
        const extraRows = this.db
          .prepare(
            `SELECT personal_files.* FROM personal_files WHERE ${extraWhere.join(' AND ')}`,
          )
          .all(JSON.stringify(extraIds), ...nonFtsParams) as PersonalFileRow[];
        const rowById = new Map(extraRows.map((r) => [r.item_id, r]));
        for (const id of extraIds) {
          const row = rowById.get(id);
          if (row) combinedRows.push(row);
        }
      }
      if (query.sort === 'oldest') {
        combinedRows.sort((a, b) => a.updated_date.localeCompare(b.updated_date));
      } else if (query.sort === 'newest') {
        combinedRows.sort((a, b) => b.updated_date.localeCompare(a.updated_date));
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
      .prepare(`SELECT personal_files.* ${fromClause} ${whereClause} ${orderBy} LIMIT ? OFFSET ?`)
      .all(...params, pageSize, offset) as PersonalFileRow[];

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
    const row = this.db
      .prepare('SELECT * FROM personal_files WHERE item_id = ?')
      .get(id);
    return row ? this.rowToLibraryItem(row as PersonalFileRow) : null;
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // ignore close errors
    }
  }
}
