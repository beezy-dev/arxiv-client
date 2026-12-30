import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_EMBEDDING_MODELS,
  formatEmbeddingInput,
  getModelSpec,
  truncateAndNormalize,
} from '../embeddings/model-catalog.ts';
import {
  LicenseAcknowledgementRequiredError,
  ModelDownloader,
  UnknownModelError,
} from '../embeddings/model-downloader.ts';

describe('model-catalog and model-downloader', () => {
  let tempDir = '';

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'talamasca-dl-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('includes Qwen3, Nomic, and Jina with proper license flags and prefixes', () => {
    const qwen = getModelSpec('qwen3-embedding-0.6b')!;
    const nomic = getModelSpec('nomic-embed-text-v1.5')!;
    const jina = getModelSpec('jina-embeddings-v3')!;

    expect(BUILTIN_EMBEDDING_MODELS.length).toBeGreaterThanOrEqual(4);
    expect(qwen.license).toBe('Apache-2.0');
    expect(qwen.requiresLicenseAck).toBe(false);
    expect(formatEmbeddingInput(nomic, 'attention', 'query')).toBe('search_query: attention');
    expect(formatEmbeddingInput(nomic, 'attention', 'document')).toBe('search_document: attention');
    expect(jina.license).toBe('CC-BY-NC-4.0');
    expect(jina.requiresLicenseAck).toBe(true);

    const vec = truncateAndNormalize(Float32Array.from([3, 4, 100]), 2);
    expect(vec.length).toBe(2);
    expect(Math.abs(vec[0] - 0.6)).toBeLessThan(1e-5);
    expect(Math.abs(vec[1] - 0.8)).toBeLessThan(1e-5);
  });

  it('blocks CC-BY-NC-4.0 download without acknowledgement and supports resumable Range downloads', async () => {
    const downloader = new ModelDownloader(tempDir);

    await expect(
      downloader.download('jina-embeddings-v3', { acceptNonCommercialLicense: false }),
    ).rejects.toThrow(LicenseAcknowledgementRequiredError);

    // Seed partial file to verify HTTP Range header resume
    const modelDir = downloader.getModelDir('nomic-embed-text-v1.5');
    const partDir = path.join(modelDir);
    const { mkdirSync } = await import('node:fs');
    mkdirSync(partDir, { recursive: true });
    writeFileSync(path.join(modelDir, 'model_quantized.onnx.part'), 'PART1-', 'utf8');

    const fakeFetch = vi.fn(async (url: string, init?: RequestInit) => {
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      if (url.endsWith('model_quantized.onnx')) {
        expect(hdrs.Range).toBe('bytes=6-');
        return new Response('PART2', { status: 206 });
      }
      return new Response('{"model":{"type":"WordPiece","vocab":{}}}', { status: 200 });
    });

    const manifest = await downloader.download('nomic-embed-text-v1.5', {
      format: 'onnx',
      fetchImpl: fakeFetch as unknown as typeof fetch,
    });

    expect(downloader.isInstalled('nomic-embed-text-v1.5')).toBe(true);
    const saved = readFileSync(path.join(modelDir, 'model_quantized.onnx'), 'utf8');
    expect(saved).toBe('PART1-PART2');
    const expectedSha = createHash('sha256').update('PART1-PART2').digest('hex');
    expect(manifest.files[0].sha256).toBe(expectedSha);
  });

  it('rejects path-traversal slugs, tracks Content-Length, and cancels in-flight downloads', async () => {
    const downloader = new ModelDownloader(tempDir);
    expect(() => downloader.getModelDir('../evil')).toThrow(UnknownModelError);
    expect(() => downloader.getModelDir('a/b')).toThrow(UnknownModelError);

    let observedTotal = 0;
    const contentLenFetch = vi.fn(async (url: string) => {
      const payload = url.endsWith('model_quantized.onnx') ? 'ONNXDATA' : '{}';
      return new Response(payload, {
        status: 200,
        headers: { 'content-length': String(Buffer.byteLength(payload)) },
      });
    });
    await downloader.download('nomic-embed-text-v1.5', {
      format: 'onnx',
      fetchImpl: contentLenFetch as unknown as typeof fetch,
      onProgress: (st) => {
        if (st.status === 'ready') observedTotal = st.totalBytes;
      },
    });
    expect(observedTotal).toBe(10);

    // Cancel an in-flight download cleanly
    const hangingFetch = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
        }),
    );
    const dlPromise = downloader.download('qwen3-embedding-0.6b', {
      format: 'onnx',
      fetchImpl: hangingFetch as unknown as typeof fetch,
    });
    expect(downloader.cancel('qwen3-embedding-0.6b')).toBe(true);
    await expect(dlPromise).rejects.toThrow();
    expect(downloader.getDownloadState('qwen3-embedding-0.6b').status).toBe('cancelled');
  });
});
