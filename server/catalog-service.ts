import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import type {
  ArxivPaper,
  CatalogMode,
  CategoryCount,
  IndexStatus,
  PaginatedPapersResponse,
  PaperQuery,
} from './types.ts';
import { findPaperByIdInJsonl, scanJsonlPapers } from './jsonl-scanner.ts';
import { listDownloadedArxivIds } from './pdf-proxy.ts';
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
}

export class CatalogService {
  readonly metadataPath: string;
  readonly cacheDir: string;
  readonly localPdfDir: string;
  readonly dbPath: string;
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
    this.metadataPath = path.resolve(options.metadataPath);
    this.cacheDir = path.resolve(options.cacheDir);
    this.localPdfDir = options.localPdfDir
      ? path.resolve(options.localPdfDir)
      : path.join(this.cacheDir, 'pdfs');
    this.dbPath = path.join(
      this.cacheDir,
      options.dbFileName ?? 'arxiv-index.sqlite',
    );
    this.autoIndex = options.autoIndex ?? true;

    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    this.workerScriptPath = path.join(currentDir, 'index-worker.mjs');
    const isBun = typeof (globalThis as Record<string, unknown>).Bun !== 'undefined';
    this.useWorker =
      options.useWorker ?? (!isBun && existsSync(this.workerScriptPath));

    this.init();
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
    if (this.reader) {
      return this.reader.queryPapers(effectiveQuery);
    }
    return scanJsonlPapers(this.metadataPath, effectiveQuery, {
      mode: this.mode === 'indexing' ? 'indexing' : 'streaming',
    });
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
  }
}
