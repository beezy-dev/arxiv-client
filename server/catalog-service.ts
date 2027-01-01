import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import {
  ARXIV_KAGGLE_DATASET_URL,
  type ArxivPaper,
  type ArxivSettings,
  type CatalogMode,
  type CatalogueId,
  type CategoryCount,
  type DocumentMarkdownResponse,
  type IndexStatus,
  type MetadataPathValidation,
  type PaginatedPapersResponse,
  type PaperQuery,
  type PassageIndexStatus,
  type PassageSearchResponse,
} from './types.ts';
import { getLatestVersion, isValidArxivId } from './gcs-utils.ts';
import {
  findPaperByIdInJsonl,
  matchesPaperQuery,
  scanJsonlPapers,
} from './jsonl-scanner.ts';
import { PassageStore, type SearchPassagesOptions } from './passage-store.ts';
import { PdfIndexer, type IndexPdfOptions } from './pdf-indexer.ts';
import {
  getLocalPdfStatus,
  InvalidArxivIdError,
  listDownloadedArxivIds,
  listDownloadedPdfFiles,
} from './pdf-proxy.ts';
import { mergeParsedQualifiers } from './query-parser.ts';
import {
  buildSqliteIndex,
  isIndexValid,
  SqliteCatalogReader,
} from './sqlite-core.mjs';

const FALLBACK_CATEGORIES: CategoryCount[] = [
  'cs.LG',
  'cs.AI',
  'cs.CL',
  'cs.CV',
  'hep-ph',
  'quant-ph',
  'math.CO',
  'cond-mat.supr-con',
  'astro-ph',
  'gr-qc',
  'hep-th',
  'stat.ML',
  'physics.optics',
  'math.AG',
  'cond-mat.mes-hall',
].map((code) => ({ code, count: null }));

export interface CatalogServiceOptions {
  metadataPath: string;
  cacheDir: string;
  localPdfDir?: string;
  autoIndex?: boolean;
  useWorker?: boolean;
  dbFileName?: string;
  allowPersistedSettings?: boolean;
}

export class CatalogService {
  private _metadataPath: string;
  readonly cacheDir: string;
  readonly localPdfDir: string;
  readonly dbPath: string;
  readonly passagesDbPath: string;
  readonly settingsPath: string;
  readonly passageStore: PassageStore;
  readonly pdfIndexer: PdfIndexer;
  private readonly autoIndex: boolean;
  private readonly useWorker: boolean;
  private readonly workerScriptPath: string;

  private reader: SqliteCatalogReader | null = null;
  private worker: Worker | null = null;
  private inProcessTask: Promise<void> | null = null;
  private abortCurrentIndex = false;
  private mode: CatalogMode = 'streaming';
  private indexedCount = 0;
  private bytesRead = 0;
  private fileSizeBytes = 0;
  private error: string | null = null;
  private disposed = false;

  constructor(options: CatalogServiceOptions) {
    this._metadataPath = path.resolve(options.metadataPath);
    this.cacheDir = path.resolve(options.cacheDir);
    this.localPdfDir = options.localPdfDir
      ? path.resolve(options.localPdfDir)
      : path.join(this.cacheDir, 'pdfs');
    this.dbPath = path.join(
      this.cacheDir,
      options.dbFileName ?? 'arxiv-index.sqlite',
    );
    this.passagesDbPath = path.join(this.cacheDir, 'arxiv-passages.sqlite');
    this.settingsPath = path.join(this.cacheDir, 'arxiv-settings.json');
    if (options.allowPersistedSettings !== false && existsSync(this.settingsPath)) {
      try {
        const parsed = JSON.parse(readFileSync(this.settingsPath, 'utf8')) as {
          metadataPath?: unknown;
        };
        if (
          typeof parsed?.metadataPath === 'string' &&
          parsed.metadataPath.trim().length > 0
        ) {
          this._metadataPath = path.resolve(parsed.metadataPath.trim());
        }
      } catch {
        // ignore unreadable settings file and fall back to configured path
      }
    }
    this.passageStore = new PassageStore(this.passagesDbPath);
    this.pdfIndexer = new PdfIndexer({
      passageStore: this.passageStore,
      localPdfDir: this.localPdfDir,
    });
    this.autoIndex = options.autoIndex ?? true;

    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    this.workerScriptPath = path.join(currentDir, 'index-worker.mjs');
    const isBun = typeof (globalThis as Record<string, unknown>).Bun !== 'undefined';
    this.useWorker =
      options.useWorker ?? (!isBun && existsSync(this.workerScriptPath));

    this.init();
  }

  get metadataPath(): string {
    return this._metadataPath;
  }

  getArxivSettings(): ArxivSettings {
    const exists = existsSync(this._metadataPath);
    let fileSizeBytes = this.fileSizeBytes;
    if (exists) {
      try {
        fileSizeBytes = statSync(this._metadataPath).size;
      } catch {
        // keep cached size
      }
    } else {
      fileSizeBytes = 0;
    }
    return {
      metadataPath: this._metadataPath,
      exists,
      fileSizeBytes,
      cacheDir: this.cacheDir,
      localPdfDir: this.localPdfDir,
      dbPath: this.dbPath,
      kaggleUrl: ARXIV_KAGGLE_DATASET_URL,
      indexStatus: this.getStatus(),
    };
  }

  /** Non-mutating check of a candidate snapshot path with first-record preview. */
  inspectMetadataPath(candidate: string): MetadataPathValidation {
    const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
    const base: MetadataPathValidation = {
      path: trimmed,
      valid: false,
      exists: false,
      sizeBytes: 0,
      reason: null,
      firstRecord: null,
    };
    if (!trimmed) {
      return { ...base, reason: 'Enter the path to arxiv-metadata-oai-snapshot.json.' };
    }
    const resolved = path.resolve(trimmed);
    base.path = resolved;
    let stats;
    try {
      stats = statSync(resolved);
    } catch {
      return { ...base, reason: 'File not found.' };
    }
    base.exists = true;
    if (!stats.isFile()) {
      return { ...base, reason: 'Path is not a regular file.' };
    }
    base.sizeBytes = stats.size;
    if (stats.size === 0) {
      return { ...base, reason: 'File is empty.' };
    }
    let fd: number | null = null;
    try {
      fd = openSync(resolved, 'r');
      const buf = Buffer.alloc(Math.min(64 * 1024, stats.size));
      const read = readSync(fd, buf, 0, buf.length, 0);
      const text = buf.subarray(0, read).toString('utf8');
      const firstLine = text.split('\n', 1)[0];
      const parsed = JSON.parse(firstLine) as { id?: unknown; title?: unknown };
      if (typeof parsed?.id !== 'string' || typeof parsed?.title !== 'string') {
        return {
          ...base,
          reason: 'First line is JSON but has no "id" and "title" (expected one arXiv record per line).',
        };
      }
      return {
        ...base,
        valid: true,
        firstRecord: {
          id: parsed.id,
          title: parsed.title.replace(/\s+/g, ' ').trim(),
        },
      };
    } catch {
      return {
        ...base,
        reason: 'Not a JSON-lines arXiv snapshot (first line is not valid JSON).',
      };
    } finally {
      if (fd !== null) closeSync(fd);
    }
  }

  async setMetadataPath(
    nextPath: string,
    options: { autoRebuild?: boolean } = {},
  ): Promise<ArxivSettings> {
    if (typeof nextPath !== 'string' || !nextPath.trim()) {
      throw new Error('Invalid metadata snapshot path: path must be non-empty.');
    }
    const resolved = path.resolve(nextPath.trim());
    if (!existsSync(resolved)) {
      throw new Error(
        `Invalid metadata snapshot path: file not found at ${resolved}`,
      );
    }
    let stats;
    try {
      stats = statSync(resolved);
    } catch (err) {
      throw new Error(
        `Invalid metadata snapshot path: cannot inspect ${resolved}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!stats.isFile()) {
      throw new Error(
        `Invalid metadata snapshot path: ${resolved} is not a regular file.`,
      );
    }

    this.abortCurrentIndex = true;
    if (this.worker) {
      await this.worker.terminate();
      this.worker = null;
    }
    if (this.inProcessTask) {
      await this.inProcessTask;
      this.inProcessTask = null;
    }
    this.reader?.close();
    this.reader = null;
    this.indexedCount = 0;
    this.bytesRead = 0;
    this.error = null;

    mkdirSync(this.cacheDir, { recursive: true });
    writeFileSync(
      this.settingsPath,
      JSON.stringify({ metadataPath: resolved }, null, 2),
      'utf8',
    );

    this._metadataPath = resolved;
    this.fileSizeBytes = stats.size;

    if (isIndexValid(this.dbPath, this._metadataPath)) {
      this.openReader();
    } else if (options.autoRebuild !== false) {
      this.startIndexing();
    } else {
      this.mode = 'streaming';
    }

    return this.getArxivSettings();
  }

  private init(): void {
    if (!existsSync(this.metadataPath)) {
      this.error = `Metadata snapshot not found at ${this.metadataPath}`;
      this.mode = 'streaming';
      return;
    }

    try {
      this.fileSizeBytes = statSync(this.metadataPath).size;
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
      return;
    }

    if (isIndexValid(this.dbPath, this.metadataPath)) {
      this.openReader();
      return;
    }

    if (this.autoIndex) {
      this.startIndexing();
      setTimeout(() => {
        if (!this.disposed) {
          this.pdfIndexer.scanLocalPdfDir();
        }
      }, 0);
    }
  }

  private openReader(): void {
    try {
      this.reader?.close();
    } catch {
      // ignore close errors
    }
    this.reader = new SqliteCatalogReader(this.dbPath, this.metadataPath);
    this.indexedCount = this.reader.getTotalCount();
    this.bytesRead = this.fileSizeBytes;
    this.mode = 'indexed';
    this.error = null;
  }

  startIndexing(): void {
    if (this.disposed || this.worker || this.inProcessTask) {
      return;
    }
    if (!existsSync(this.metadataPath)) {
      this.error = `Metadata snapshot not found at ${this.metadataPath}`;
      return;
    }

    this.mode = 'indexing';
    this.indexedCount = 0;
    this.bytesRead = 0;
    this.error = null;
    this.abortCurrentIndex = false;

    if (!this.useWorker) {
      const task = buildSqliteIndex({
        sourcePath: this.metadataPath,
        dbPath: this.dbPath,
        yieldBetweenBatches: true,
        shouldAbort: () => this.disposed || this.abortCurrentIndex,
        onProgress: (progress) => {
          if (this.disposed || this.abortCurrentIndex) return;
          this.indexedCount = progress.indexedCount;
          this.bytesRead = progress.bytesRead;
          if (progress.totalBytes > 0) {
            this.fileSizeBytes = progress.totalBytes;
          }
        },
      })
        .then(() => {
          if (!this.disposed && !this.abortCurrentIndex) {
            this.openReader();
          }
        })
        .catch((err) => {
          if (this.disposed || this.abortCurrentIndex) return;
          this.error = err instanceof Error ? err.message : String(err);
          this.mode = this.reader ? 'indexed' : 'streaming';
        })
        .finally(() => {
          if (this.inProcessTask === task) {
            this.inProcessTask = null;
          }
        });
      this.inProcessTask = task;
      return;
    }

    const worker = new Worker(this.workerScriptPath, {
      workerData: {
        sourcePath: this.metadataPath,
        dbPath: this.dbPath,
      },
    });
    this.worker = worker;

    worker.on('message', (msg: { type: string; indexedCount?: number; bytesRead?: number; totalBytes?: number; error?: string }) => {
      if (this.disposed) return;
      if (msg.type === 'progress') {
        this.indexedCount = msg.indexedCount ?? this.indexedCount;
        this.bytesRead = msg.bytesRead ?? this.bytesRead;
        if (typeof msg.totalBytes === 'number' && msg.totalBytes > 0) {
          this.fileSizeBytes = msg.totalBytes;
        }
      } else if (msg.type === 'done') {
        this.worker = null;
        this.openReader();
      } else if (msg.type === 'error') {
        this.worker = null;
        this.error = msg.error ?? 'Unknown indexing error';
        this.mode = this.reader ? 'indexed' : 'streaming';
      }
    });

    worker.on('error', (err) => {
      if (this.disposed) return;
      this.worker = null;
      this.error = err instanceof Error ? err.message : String(err);
      this.mode = this.reader ? 'indexed' : 'streaming';
    });

    worker.on('exit', (code) => {
      if (this.worker === worker) {
        this.worker = null;
        if (code !== 0 && !this.disposed && this.mode === 'indexing') {
          this.error = `Index worker exited with code ${code}`;
          this.mode = this.reader ? 'indexed' : 'streaming';
        }
      }
    });
  }

  async rebuildIndex(): Promise<IndexStatus> {
    this.abortCurrentIndex = true;
    if (this.worker) {
      await this.worker.terminate();
      this.worker = null;
    }
    if (this.inProcessTask) {
      await this.inProcessTask;
      this.inProcessTask = null;
    }
    this.reader?.close();
    this.reader = null;
    this.startIndexing();
    return this.getStatus();
  }

  refreshReaderFromDisk(): boolean {
    if (isIndexValid(this.dbPath, this.metadataPath)) {
      this.openReader();
      return true;
    }
    return false;
  }

  getStatus(): IndexStatus {
    const progressPercent =
      this.mode === 'indexed'
        ? 100
        : this.fileSizeBytes > 0
          ? Math.min(99, Math.round((this.bytesRead / this.fileSizeBytes) * 100))
          : 0;
    const estimatedTotal =
      this.mode === 'indexed'
        ? this.indexedCount
        : this.indexedCount > 1000 && this.bytesRead > 0
          ? Math.round((this.indexedCount / this.bytesRead) * this.fileSizeBytes)
          : null;

    return {
      mode: this.mode,
      indexedCount: this.indexedCount,
      estimatedTotal,
      progressPercent,
      fileSizeBytes: this.fileSizeBytes,
      filePath: path.basename(this.metadataPath),
      error: this.error,
    };
  }

  async queryPapers(query: PaperQuery = {}): Promise<PaginatedPapersResponse> {
    const merged = mergeParsedQualifiers(query);
    const needsDownloaded = Boolean(
      merged.downloadedOnly || merged.excludeDownloaded,
    );
    const downloadedList = needsDownloaded
      ? Array.from(listDownloadedArxivIds(this.localPdfDir))
      : null;
    const effectiveQuery: PaperQuery = downloadedList
      ? {
          ...merged,
          ...(merged.downloadedOnly ? { ids: downloadedList } : {}),
          ...(merged.excludeDownloaded ? { excludeIds: downloadedList } : {}),
        }
      : merged;
    const rawQ = effectiveQuery.q?.trim();
    let res: PaginatedPapersResponse;

    if (rawQ && effectiveQuery.downloadedOnly) {
      const pageSize = Math.min(
        100,
        Math.max(1, Math.floor(effectiveQuery.pageSize ?? 20)),
      );
      const page = Math.max(1, Math.floor(effectiveQuery.page ?? 1));
      const offset =
        typeof effectiveQuery.offset === 'number' && effectiveQuery.offset >= 0
          ? Math.floor(effectiveQuery.offset)
          : (page - 1) * pageSize;

      const start = Date.now();
      const allMetaItems: ArxivPaper[] = [];
      let metaOffset = 0;
      let lastChunk: PaginatedPapersResponse | null = null;
      while (metaOffset < 1000) {
        const chunkQuery: PaperQuery = {
          ...effectiveQuery,
          page: 1,
          offset: metaOffset,
          pageSize: 100,
        };
        const chunk = this.reader
          ? await this.reader.queryPapers(chunkQuery)
          : await scanJsonlPapers(this.metadataPath, chunkQuery, {
              mode: this.mode === 'indexing' ? 'indexing' : 'streaming',
            });
        lastChunk = chunk;
        allMetaItems.push(...chunk.items);
        if (!chunk.hasMore || chunk.items.length === 0) break;
        metaOffset += chunk.items.length;
      }

      const passageHits = this.passageStore.searchPassages({
        q: rawQ,
        catalogueId: 'arxiv',
        limit: 100,
      });
      const existingIds = new Set(allMetaItems.map((p) => p.id));
      const missingIds = Array.from(
        new Set(passageHits.items.map((p) => p.itemId)),
      ).filter((id) => !existingIds.has(id));

      const combined = [...allMetaItems];
      if (missingIds.length > 0) {
        const filterWithoutQ: PaperQuery = { ...effectiveQuery, q: undefined };
        for (const id of missingIds) {
          const paper = await this.getPaperById(id);
          if (paper && matchesPaperQuery(paper, filterWithoutQ)) {
            combined.push(paper);
          }
        }
      }

      const total = combined.length;
      const items = combined.slice(offset, offset + pageSize);
      res = {
        items,
        page,
        pageSize,
        total,
        hasMore: offset + items.length < total,
        mode:
          lastChunk?.mode ??
          (this.reader
            ? 'indexed'
            : this.mode === 'indexing'
              ? 'indexing'
              : 'streaming'),
        partial: Boolean(lastChunk?.partial),
        queryTimeMs: Date.now() - start,
      };
    } else {
      res = this.reader
        ? await this.reader.queryPapers(effectiveQuery)
        : await scanJsonlPapers(this.metadataPath, effectiveQuery, {
            mode: this.mode === 'indexing' ? 'indexing' : 'streaming',
          });
    }

    if (rawQ && res.items.length > 0) {
      const matchedPassages = this.passageStore.getPassagesForItems(
        'arxiv',
        res.items.map((p) => p.id),
        rawQ,
        2,
      );
      if (Object.keys(matchedPassages).length > 0) {
        res = { ...res, matchedPassages };
      }
    }

    return res;
  }

  searchPassages(options: SearchPassagesOptions): PassageSearchResponse {
    return this.passageStore.searchPassages(options);
  }

  async resolveLocalVersion(id: string, requestedVersion?: string): Promise<string> {
    if (requestedVersion) return requestedVersion;
    const paper = await this.getPaperById(id);
    if (paper) {
      const latest = getLatestVersion(paper);
      if (getLocalPdfStatus(id, this.localPdfDir, latest).downloaded) {
        return latest;
      }
      if (Array.isArray(paper.versions)) {
        for (let i = paper.versions.length - 1; i >= 0; i -= 1) {
          const v = paper.versions[i]?.version;
          if (v && getLocalPdfStatus(id, this.localPdfDir, v).downloaded) {
            return v;
          }
        }
      }
      return latest;
    }
    const localMatch = listDownloadedPdfFiles(this.localPdfDir).find(
      (f) => f.id === id,
    );
    return localMatch?.version ?? 'v1';
  }

  async getDocumentMarkdown(
    id: string,
    version?: string,
    catalogueId: CatalogueId = 'arxiv',
  ): Promise<DocumentMarkdownResponse | null> {
    const cleanId = id.trim();
    if (!cleanId || (catalogueId === 'arxiv' && !isValidArxivId(cleanId))) {
      throw new InvalidArxivIdError(id);
    }
    const resolvedVersion = await this.resolveLocalVersion(cleanId, version);
    const existing = this.passageStore.getDocumentMarkdown(
      catalogueId,
      cleanId,
      resolvedVersion,
    );
    if (existing) {
      return existing;
    }
    if (!getLocalPdfStatus(cleanId, this.localPdfDir, resolvedVersion).downloaded) {
      return null;
    }
    await this.pdfIndexer.indexPdf(cleanId, resolvedVersion, { catalogueId });
    return this.passageStore.getDocumentMarkdown(
      catalogueId,
      cleanId,
      resolvedVersion,
    );
  }

  indexLocalPdf(id: string, version?: string, options?: IndexPdfOptions) {
    return this.pdfIndexer.indexPdf(id, version ?? 'v1', options);
  }

  enqueuePdfIndex(id: string, version?: string, catalogueId: CatalogueId = 'arxiv'): void {
    this.pdfIndexer.enqueuePdf(id, version ?? 'v1', catalogueId, false);
  }

  scanAndIndexLocalPdfs(): number {
    return this.pdfIndexer.scanLocalPdfDir();
  }

  waitForPassageIndexer(): Promise<void> {
    return this.pdfIndexer.waitForIdle();
  }

  getPassageStatus(): PassageIndexStatus {
    return this.pdfIndexer.getStatus();
  }

  async getPaperById(id: string): Promise<ArxivPaper | null> {
    if (this.reader) {
      return this.reader.getPaperById(id);
    }
    return findPaperByIdInJsonl(this.metadataPath, id);
  }

  getCategories(limit = 50): CategoryCount[] {
    if (this.reader) {
      return this.reader.getTopCategories(limit);
    }
    return FALLBACK_CATEGORIES.slice(0, limit);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.abortCurrentIndex = true;
    if (this.worker) {
      const w = this.worker;
      this.worker = null;
      await w.terminate();
    }
    if (this.inProcessTask) {
      await this.inProcessTask;
      this.inProcessTask = null;
    }
    this.reader?.close();
    this.reader = null;
    await this.pdfIndexer.dispose();
    this.passageStore.close();
  }
}
