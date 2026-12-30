import { createHash } from 'node:crypto';
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
  getModelSpec,
  type EmbeddingModelSpec,
  type ModelArtifactFormat,
} from './model-catalog.ts';

export class LicenseAcknowledgementRequiredError extends Error {
  constructor(spec: EmbeddingModelSpec) {
    super(
      `Model '${spec.slug}' (${spec.license}) requires explicit non-commercial license acknowledgement before downloading.`,
    );
    this.name = 'LicenseAcknowledgementRequiredError';
  }
}

export class UnknownModelError extends Error {
  constructor(slug: string) {
    super(`Unknown embedding model: ${slug}`);
    this.name = 'UnknownModelError';
  }
}

export interface InstalledModelManifest {
  slug: string;
  format: ModelArtifactFormat;
  installedAt: string;
  licenseAcceptedAt?: string;
  files: Array<{
    name: string;
    sizeBytes: number;
    sha256: string;
  }>;
}

export interface ModelDownloadState {
  slug: string;
  status: 'idle' | 'downloading' | 'verifying' | 'ready' | 'error' | 'cancelled';
  format: ModelArtifactFormat;
  bytesDownloaded: number;
  totalBytes: number;
  percent: number;
  currentFile: string | null;
  error: string | null;
}

async function computeFileSha256(filePath: string): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

export class ModelDownloader {
  readonly modelsDir: string;
  private readonly states = new Map<string, ModelDownloadState>();
  private readonly controllers = new Map<string, AbortController>();

  constructor(cacheDir: string) {
    this.modelsDir = path.join(cacheDir, 'models');
    mkdirSync(this.modelsDir, { recursive: true });
  }

  getModelDir(slug: string): string {
    if (!/^[a-zA-Z0-9._-]+$/.test(slug) || slug === '.' || slug === '..') {
      throw new UnknownModelError(slug);
    }
    return path.join(this.modelsDir, slug);
  }

  getManifestPath(slug: string): string {
    return path.join(this.getModelDir(slug), 'installed.json');
  }

  getInstalledManifest(slug: string): InstalledModelManifest | null {
    const manifestPath = this.getManifestPath(slug);
    if (!existsSync(manifestPath)) return null;
    try {
      const parsed = JSON.parse(
        readFileSync(manifestPath, 'utf8'),
      ) as InstalledModelManifest;
      if (!parsed || parsed.slug !== slug || !Array.isArray(parsed.files)) {
        return null;
      }
      const dir = this.getModelDir(slug);
      for (const f of parsed.files) {
        if (!existsSync(path.join(dir, f.name))) return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  isInstalled(slug: string): boolean {
    return this.getInstalledManifest(slug) !== null;
  }

  getDownloadState(slug: string): ModelDownloadState {
    const existing = this.states.get(slug);
    if (existing) return { ...existing };
    const installed = this.getInstalledManifest(slug);
    if (installed) {
      const total = installed.files.reduce((sum, f) => sum + f.sizeBytes, 0);
      return {
        slug,
        status: 'ready',
        format: installed.format,
        bytesDownloaded: total,
        totalBytes: total,
        percent: 100,
        currentFile: null,
        error: null,
      };
    }
    const spec = getModelSpec(slug);
    const defaultFormat = spec?.artifacts[0]?.format ?? 'onnx';
    const totalBytes = spec?.artifacts[0]?.totalSizeBytes ?? 0;
    return {
      slug,
      status: 'idle',
      format: defaultFormat,
      bytesDownloaded: 0,
      totalBytes,
      percent: 0,
      currentFile: null,
      error: null,
    };
  }

  cancel(slug: string): boolean {
    const ctrl = this.controllers.get(slug);
    if (!ctrl) return false;
    ctrl.abort();
    return true;
  }

  async download(
    slug: string,
    options: {
      format?: ModelArtifactFormat;
      acceptNonCommercialLicense?: boolean;
      fetchImpl?: typeof fetch;
      onProgress?: (state: ModelDownloadState) => void;
    } = {},
  ): Promise<InstalledModelManifest> {
    const spec = getModelSpec(slug);
    if (!spec) {
      throw new UnknownModelError(slug);
    }
    if (spec.requiresLicenseAck && !options.acceptNonCommercialLicense) {
      throw new LicenseAcknowledgementRequiredError(spec);
    }

    const artifact =
      (options.format
        ? spec.artifacts.find((a) => a.format === options.format)
        : undefined) ?? spec.artifacts[0];
    if (!artifact) {
      throw new Error(`No artifact format available for model '${slug}'.`);
    }

    const dir = this.getModelDir(slug);
    mkdirSync(dir, { recursive: true });

    const prevCtrl = this.controllers.get(slug);
    if (prevCtrl) prevCtrl.abort();
    const controller = new AbortController();
    this.controllers.set(slug, controller);

    const fetchImpl = options.fetchImpl ?? fetch;
    const totalBytes = artifact.files.reduce((sum, f) => sum + f.sizeBytes, 0);
    let completedBytes = 0;

    const state: ModelDownloadState = {
      slug,
      status: 'downloading',
      format: artifact.format,
      bytesDownloaded: 0,
      totalBytes,
      percent: 0,
      currentFile: null,
      error: null,
    };
    const emit = () => {
      state.percent =
        state.totalBytes > 0
          ? Math.min(99, Math.round((state.bytesDownloaded / state.totalBytes) * 100))
          : 0;
      this.states.set(slug, { ...state });
      options.onProgress?.({ ...state });
    };
    emit();

    const installedFiles: InstalledModelManifest['files'] = [];

    try {
      for (const file of artifact.files) {
        const destPath = path.join(dir, file.name);
        const partPath = `${destPath}.part`;
        state.currentFile = file.name;
        emit();

        let existingBytes = 0;
        if (existsSync(partPath)) {
          existingBytes = statSync(partPath).size;
        }

        const headers: Record<string, string> = {
          'User-Agent': 'talamasca-library/0.1',
        };
        if (existingBytes > 0) {
          headers.Range = `bytes=${existingBytes}-`;
        }

        const res = await fetchImpl(file.url, {
          headers,
          redirect: 'follow',
          signal: controller.signal,
        });

        if (!res.ok && res.status !== 206) {
          throw new Error(`HTTP ${res.status} downloading ${file.name}`);
        }

        const appendMode = res.status === 206 && existingBytes > 0;
        if (!appendMode) {
          existingBytes = 0;
        }

        const contentLenHeader = res.headers.get('content-length');
        const contentLen = contentLenHeader ? Number.parseInt(contentLenHeader, 10) : Number.NaN;
        if (Number.isFinite(contentLen) && contentLen > 0) {
          const actualFileTotal = appendMode ? existingBytes + contentLen : contentLen;
          const delta = actualFileTotal - file.sizeBytes;
          if (delta !== 0 && state.totalBytes + delta > 0) {
            state.totalBytes += delta;
          }
        }

        const writer = createWriteStream(partPath, {
          flags: appendMode ? 'a' : 'w',
        });

        let fileBytes = existingBytes;
        try {
          if (res.body) {
            const reader = res.body.getReader();
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value && value.byteLength > 0) {
                await new Promise<void>((resolve, reject) => {
                  writer.write(value, (err) => (err ? reject(err) : resolve()));
                });
                fileBytes += value.byteLength;
                state.bytesDownloaded = completedBytes + fileBytes;
                emit();
              }
            }
          } else {
            const buf = new Uint8Array(await res.arrayBuffer());
            await new Promise<void>((resolve, reject) => {
              writer.write(buf, (err) => (err ? reject(err) : resolve()));
            });
            fileBytes += buf.byteLength;
            state.bytesDownloaded = completedBytes + fileBytes;
            emit();
          }
        } finally {
          await new Promise<void>((resolve) => writer.end(() => resolve()));
        }

        state.status = 'verifying';
        emit();

        const computedSha = await computeFileSha256(partPath);
        if (file.sha256 && file.sha256.toLowerCase() !== computedSha.toLowerCase()) {
          rmSync(partPath, { force: true });
          throw new Error(
            `SHA-256 mismatch for ${file.name}: expected ${file.sha256}, got ${computedSha}`,
          );
        }

        renameSync(partPath, destPath);
        completedBytes += fileBytes;
        state.bytesDownloaded = completedBytes;
        state.status = 'downloading';
        installedFiles.push({
          name: file.name,
          sizeBytes: fileBytes,
          sha256: computedSha,
        });
      }

      const manifest: InstalledModelManifest = {
        slug,
        format: artifact.format,
        installedAt: new Date().toISOString(),
        licenseAcceptedAt: spec.requiresLicenseAck
          ? new Date().toISOString()
          : undefined,
        files: installedFiles,
      };
      const manifestTmp = `${this.getManifestPath(slug)}.tmp`;
      writeFileSync(manifestTmp, JSON.stringify(manifest, null, 2), 'utf8');
      renameSync(manifestTmp, this.getManifestPath(slug));

      state.status = 'ready';
      state.currentFile = null;
      state.totalBytes = completedBytes;
      state.bytesDownloaded = completedBytes;
      state.percent = 100;
      this.states.set(slug, { ...state });
      options.onProgress?.({ ...state });
      return manifest;
    } catch (err) {
      const aborted = controller.signal.aborted;
      state.status = aborted ? 'cancelled' : 'error';
      state.error = aborted
        ? 'Download cancelled.'
        : err instanceof Error
          ? err.message
          : String(err);
      this.states.set(slug, { ...state });
      options.onProgress?.({ ...state });
      throw err;
    } finally {
      if (this.controllers.get(slug) === controller) {
        this.controllers.delete(slug);
      }
    }
  }
}
