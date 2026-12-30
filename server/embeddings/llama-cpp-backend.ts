import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import {
  findLlamaServerBinary,
  type ComputeDevice,
  type EmbeddingBackend,
} from './backend.ts';
import {
  formatEmbeddingInput,
  truncateAndNormalize,
  type EmbeddingModelSpec,
} from './model-catalog.ts';

async function getFreePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('Failed to allocate ephemeral port for llama-server.'));
        return;
      }
      const port = addr.port;
      srv.close(() => resolve(port));
    });
  });
}

export interface LlamaCppBackendOptions {
  model: EmbeddingModelSpec;
  ggufPath?: string;
  device: ComputeDevice;
  dims?: number;
  batchSize?: number;
  baseUrl?: string;
  binaryPath?: string;
  cacheDir?: string;
  fetchImpl?: typeof fetch;
  spawnImpl?: typeof spawn;
}

export class LlamaCppBackend implements EmbeddingBackend {
  readonly id = 'llama-cpp' as const;
  readonly device: ComputeDevice;
  readonly model: EmbeddingModelSpec;
  readonly dims: number;
  private readonly ggufPath?: string;
  private readonly batchSize: number;
  private readonly explicitBaseUrl?: string;
  private readonly explicitBinaryPath?: string;
  private readonly cacheDir?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly spawnImpl: typeof spawn;

  private proc: ChildProcess | null = null;
  private activeBaseUrl: string | null = null;

  constructor(options: LlamaCppBackendOptions) {
    this.model = options.model;
    this.ggufPath = options.ggufPath;
    this.device = options.device;
    this.dims = options.dims ?? options.model.defaultDims;
    this.batchSize = Math.max(1, options.batchSize ?? 16);
    this.explicitBaseUrl = options.baseUrl?.replace(/\/+$/, '');
    this.explicitBinaryPath = options.binaryPath;
    this.cacheDir = options.cacheDir;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.spawnImpl = options.spawnImpl ?? spawn;
  }

  async load(signal?: AbortSignal): Promise<void> {
    if (this.activeBaseUrl) return;
    if (this.explicitBaseUrl) {
      this.activeBaseUrl = this.explicitBaseUrl;
      return;
    }

    const bin =
      this.explicitBinaryPath ?? findLlamaServerBinary(this.cacheDir);
    if (!bin) {
      throw new Error(
        'llama-server binary not found. Install llama.cpp or set LLAMA_SERVER_BIN.',
      );
    }
    if (!this.ggufPath) {
      throw new Error('GGUF model path is required for llama.cpp backend.');
    }

    const port = await getFreePort();
    const gpuLayers =
      this.device === 'cuda' ||
      this.device === 'metal' ||
      this.device === 'vulkan'
        ? '99'
        : '0';
    const poolingFlag =
      this.model.pooling === 'last_token'
        ? 'last'
        : this.model.pooling === 'cls'
          ? 'cls'
          : 'mean';

    const args = [
      '--model',
      this.ggufPath,
      '--embeddings',
      '--pooling',
      poolingFlag,
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '-ngl',
      gpuLayers,
    ];

    this.proc = this.spawnImpl(bin, args, { stdio: 'ignore' });
    this.activeBaseUrl = `http://127.0.0.1:${port}`;

    let startupError: Error | null = null;
    const onSpawnError = (err: Error) => {
      startupError = new Error(`Failed to spawn llama-server: ${err.message}`);
    };
    const onEarlyExit = (code: number | null, exitSignal: NodeJS.Signals | null) => {
      startupError = new Error(
        `llama-server exited prematurely during startup (code=${code ?? 'null'}, signal=${exitSignal ?? 'null'}).`,
      );
    };
    this.proc.once('error', onSpawnError);
    this.proc.once('exit', onEarlyExit);

    const detachListeners = () => {
      this.proc?.off('error', onSpawnError);
      this.proc?.off('exit', onEarlyExit);
    };

    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (startupError) {
        detachListeners();
        await this.unload();
        throw startupError;
      }
      if (signal?.aborted) {
        detachListeners();
        await this.unload();
        throw new Error('llama-server startup cancelled.');
      }
      try {
        const res = await this.fetchImpl(`${this.activeBaseUrl}/health`, {
          signal,
        });
        if (res.ok) {
          detachListeners();
          return;
        }
      } catch {
        // Retry until ready
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    detachListeners();
    await this.unload();
    throw new Error('Timed out waiting for llama-server /health.');
  }

  async embedBatch(
    texts: string[],
    kind: 'query' | 'document',
    options: { yieldPoint?: () => Promise<void>; signal?: AbortSignal } = {},
  ): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    if (!this.activeBaseUrl) {
      await this.load(options.signal);
    }

    const out: Float32Array[] = [];
    for (let start = 0; start < texts.length; start += this.batchSize) {
      if (options.signal?.aborted) {
        throw new Error('Embedding cancelled.');
      }
      const slice = texts
        .slice(start, start + this.batchSize)
        .map((t) => formatEmbeddingInput(this.model, t, kind));

      const res = await this.fetchImpl(`${this.activeBaseUrl}/v1/embeddings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          input: slice,
          model: this.model.slug,
        }),
        signal: options.signal,
      });
      if (!res.ok) {
        throw new Error(`llama-server returned HTTP ${res.status} on /v1/embeddings`);
      }

      const body = (await res.json()) as {
        data?: Array<{ index: number; embedding: number[] }>;
      };
      const rows = [...(body.data ?? [])].sort((a, b) => a.index - b.index);
      if (rows.length !== slice.length) {
        throw new Error(
          `llama-server returned ${rows.length} embeddings for ${slice.length} inputs.`,
        );
      }
      for (const row of rows) {
        out.push(truncateAndNormalize(Float32Array.from(row.embedding), this.dims));
      }

      if (options.yieldPoint && start + this.batchSize < texts.length) {
        await options.yieldPoint();
      }
    }

    return out;
  }

  async unload(): Promise<void> {
    if (this.proc) {
      try {
        this.proc.kill('SIGTERM');
      } catch {
        // ignore kill errors
      }
      this.proc = null;
    }
    this.activeBaseUrl = null;
  }
}
