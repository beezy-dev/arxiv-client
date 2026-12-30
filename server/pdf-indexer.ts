import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { CatalogueId, PassageIndexStatus } from './types.ts';
import { chunkPageText, toCanonicalId } from './chunker.ts';
import {
  PassageStore,
  type UpsertIndexedDocumentResult,
} from './passage-store.ts';
import {
  findLocalPdfPath,
  listDownloadedPdfFiles,
} from './pdf-proxy.ts';
import { extractAllLocalPdfPages } from './pdf-reader-server.ts';

interface QueueEntry {
  catalogueId: CatalogueId;
  itemId: string;
  version: string;
  force: boolean;
}

export interface PdfIndexerOptions {
  passageStore: PassageStore;
  localPdfDir: string;
}

export interface IndexPdfOptions {
  force?: boolean;
  catalogueId?: CatalogueId;
  yieldBetweenPages?: boolean;
}

export class PdfIndexer {
  private readonly passageStore: PassageStore;
  private readonly localPdfDir: string;
  private readonly queue: QueueEntry[] = [];
  private readonly queuedKeys = new Set<string>();
  private activeKey: string | null = null;
  private runningTask: Promise<void> | null = null;
  private disposed = false;

  constructor(options: PdfIndexerOptions) {
    this.passageStore = options.passageStore;
    this.localPdfDir = options.localPdfDir;
  }

  private queueKey(catalogueId: CatalogueId, itemId: string, version: string): string {
    return `${catalogueId}::${itemId}::${version}`;
  }

  async indexPdf(
    itemId: string,
    version = 'v1',
    options: IndexPdfOptions = {},
  ): Promise<UpsertIndexedDocumentResult | null> {
    const catalogueId = options.catalogueId ?? 'arxiv';
    const localPath = findLocalPdfPath(itemId, this.localPdfDir, version);
    if (!localPath) {
      return null;
    }

    if (!options.force) {
      const existing = this.passageStore.getIndexedFile(catalogueId, itemId, version);
      if (existing && existing.status === 'indexed') {
        const bytes = await readFile(localPath);
        const hash = createHash('sha256').update(bytes).digest('hex');
        if (existing.file_hash === hash) {
          return {
            catalogueId,
            itemId,
            canonicalId: toCanonicalId(catalogueId, itemId),
            version,
            pageCount: existing.page_count,
            totalChunks: 0,
            newChunks: 0,
            reusedChunks: 0,
            lowTextPages: 0,
          };
        }
      }
    }

    const extracted = await extractAllLocalPdfPages({
      id: itemId,
      localPdfDir: this.localPdfDir,
      version,
      shouldAbort: () => this.disposed,
      yieldBetweenPages: options.yieldBetweenPages ?? true,
    });

    const pages = extracted.pages.map((p) => ({
      pageNum: p.pageNum,
      markdown: p.markdown,
      charCount: p.charCount,
      hasImages: p.hasImages,
      chunks: chunkPageText(p.text),
    }));

    return this.passageStore.upsertIndexedDocument({
      catalogueId,
      itemId: extracted.id,
      version: extracted.version,
      format: 'pdf',
      fileHash: extracted.fileHash,
      pages,
    });
  }

  enqueuePdf(
    itemId: string,
    version = 'v1',
    catalogueId: CatalogueId = 'arxiv',
    force = false,
  ): void {
    if (this.disposed) return;
    const key = this.queueKey(catalogueId, itemId, version);
    if (this.queuedKeys.has(key) || this.activeKey === key) {
      return;
    }
    this.queuedKeys.add(key);
    this.queue.push({ catalogueId, itemId, version, force });
    this.scheduleDrain();
  }

  scanLocalPdfDir(): number {
    if (this.disposed) return 0;
    const files = listDownloadedPdfFiles(this.localPdfDir);
    let enqueued = 0;
    for (const file of files) {
      const existing = this.passageStore.getIndexedFile('arxiv', file.id, file.version);
      if (!existing || existing.status !== 'indexed') {
        const before = this.queuedKeys.size;
        this.enqueuePdf(file.id, file.version, 'arxiv', false);
        if (this.queuedKeys.size > before) {
          enqueued += 1;
        }
      }
    }
    return enqueued;
  }

  private scheduleDrain(): void {
    if (this.runningTask || this.disposed) {
      return;
    }
    const task = this.drainQueue().finally(() => {
      if (this.runningTask === task) {
        this.runningTask = null;
      }
      if (!this.disposed && this.queue.length > 0) {
        this.scheduleDrain();
      }
    });
    this.runningTask = task;
  }

  private async drainQueue(): Promise<void> {
    while (!this.disposed && this.queue.length > 0) {
      const entry = this.queue.shift()!;
      const key = this.queueKey(entry.catalogueId, entry.itemId, entry.version);
      this.queuedKeys.delete(key);
      this.activeKey = key;
      try {
        await this.indexPdf(entry.itemId, entry.version, {
          catalogueId: entry.catalogueId,
          force: entry.force,
          yieldBetweenPages: true,
        });
      } catch {
        // Skip unreadable or aborted PDFs so remaining queue continues cleanly
      } finally {
        this.activeKey = null;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  async waitForIdle(): Promise<void> {
    while (this.runningTask) {
      await this.runningTask;
    }
  }

  getStatus(): PassageIndexStatus {
    const stats = this.passageStore.getStats();
    let activeItemId: string | null = null;
    if (this.activeKey) {
      const parts = this.activeKey.split('::');
      activeItemId = parts.length >= 2 ? toCanonicalId(parts[0], parts[1]) : this.activeKey;
    }
    return {
      ...stats,
      queued: this.queue.length,
      activeItemId,
    };
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.queue.length = 0;
    this.queuedKeys.clear();
    await this.waitForIdle();
  }
}
