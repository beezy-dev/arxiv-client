import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  HttpOpenAiEmbeddingBackend,
  resolveEmbeddingsEndpoint,
} from '../embeddings/http-openai-backend.ts';
import {
  ByomRegistry,
  normalizeByomSpec,
  probeEmbeddingBackend,
  validateByomInput,
} from '../embeddings/byom.ts';
import { SemanticService } from '../embeddings/semantic-service.ts';
import type { EmbeddingBackend } from '../embeddings/backend.ts';
import { CatalogService } from '../catalog-service.ts';
import { createStandaloneFetchHandler } from '../standalone-handler.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Phase 6: BYOM embeddings', () => {
  it('resolves OpenAI-compatible embeddings endpoints correctly', () => {
    expect(resolveEmbeddingsEndpoint('http://localhost:11434')).toBe(
      'http://localhost:11434/v1/embeddings',
    );
    expect(resolveEmbeddingsEndpoint('http://localhost:11434/v1/')).toBe(
      'http://localhost:11434/v1/embeddings',
    );
    expect(resolveEmbeddingsEndpoint('https://api.example.com/v1/embeddings')).toBe(
      'https://api.example.com/v1/embeddings',
    );
  });

  it('embeds via HttpOpenAiEmbeddingBackend with env Bearer auth, truncation, and L2 normalization', async () => {
    let capturedAuth: string | null = null;
    let capturedBody: Record<string, unknown> | null = null;

    const fakeFetch: typeof fetch = async (_url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      capturedAuth = headers.Authorization ?? null;
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          data: [
            { index: 1, embedding: [0, 3, 4, 0] },
            { index: 0, embedding: [3, 4, 0, 0] },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const spec = normalizeByomSpec(
      {
        slug: 'ollama-bge',
        name: 'Ollama BGE',
        source: {
          kind: 'http-openai',
          baseUrl: 'http://127.0.0.1:11434/v1',
          modelName: 'bge-m3',
          apiKeyEnv: 'TEST_BYOM_KEY',
        },
        queryPrefix: 'query: ',
      },
      4,
    );

    const backend = new HttpOpenAiEmbeddingBackend({
      model: spec,
      baseUrl: 'http://127.0.0.1:11434/v1',
      modelName: 'bge-m3',
      dims: 3,
      apiKeyEnv: 'TEST_BYOM_KEY',
      env: { TEST_BYOM_KEY: 'secret-token-123' },
      fetchImpl: fakeFetch,
    });

    const vectors = await backend.embedBatch(['first', 'second'], 'query');
    expect(capturedAuth).toBe('Bearer secret-token-123');
    expect(capturedBody).toEqual({
      model: 'bge-m3',
      input: ['query: first', 'query: second'],
    });
    expect(vectors).toHaveLength(2);
    expect(vectors[0].length).toBe(3);
    // [3, 4, 0] normalized => [0.6, 0.8, 0]
    expect(vectors[0][0]).toBeCloseTo(0.6, 5);
    expect(vectors[0][1]).toBeCloseTo(0.8, 5);
    // [0, 3, 4] normalized => [0, 0.6, 0.8]
    expect(vectors[1][1]).toBeCloseTo(0.6, 5);
    expect(vectors[1][2]).toBeCloseTo(0.8, 5);
  });

  it('rejects non-finite vectors from HTTP embeddings endpoints', async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({ data: [{ index: 0, embedding: [1, Number.NaN, 0] }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );

    // JSON.stringify turns NaN into null, which is also non-finite
    const spec = normalizeByomSpec(
      {
        slug: 'bad-http',
        name: 'Bad HTTP',
        source: {
          kind: 'http-openai',
          baseUrl: 'http://127.0.0.1:11434/v1',
          modelName: 'broken',
        },
      },
      3,
    );
    const backend = new HttpOpenAiEmbeddingBackend({
      model: spec,
      baseUrl: 'http://127.0.0.1:11434/v1',
      modelName: 'broken',
      fetchImpl: fakeFetch,
    });

    await expect(backend.embedBatch(['hello'], 'query')).rejects.toThrow(/non-finite/i);
  });

  it('validates BYOM inputs (slug, built-in conflict, URL, and local paths)', () => {
    expect(() =>
      validateByomInput({
        slug: 'Bad Slug!',
        name: 'Test',
        source: { kind: 'http-openai', baseUrl: 'http://localhost:11434', modelName: 'm' },
      }),
    ).toThrow(/Invalid model slug/i);

    expect(() =>
      validateByomInput({
        slug: 'qwen3-embedding-0.6b',
        name: 'Conflict',
        source: { kind: 'http-openai', baseUrl: 'http://localhost:11434', modelName: 'm' },
      }),
    ).toThrow(/conflicts with a built-in/i);

    expect(() =>
      validateByomInput({
        slug: 'custom-http',
        name: 'Custom',
        source: { kind: 'http-openai', baseUrl: 'ftp://example.com', modelName: 'm' },
      }),
    ).toThrow(/http:\/\/ or https:\/\//i);

    const dir = makeTempDir('talamasca-onnx-');
    writeFileSync(path.join(dir, 'tokenizer.json'), '{}', 'utf8');
    expect(() =>
      validateByomInput({
        slug: 'local-onnx-test',
        name: 'Local ONNX',
        source: { kind: 'local-onnx', modelDir: dir },
      }),
    ).not.toThrow();

    const ggufPath = path.join(dir, 'custom.gguf');
    writeFileSync(ggufPath, 'GGUF', 'utf8');
    expect(() =>
      validateByomInput({
        slug: 'local-gguf-test',
        name: 'Local GGUF',
        source: { kind: 'local-gguf', ggufPath },
      }),
    ).not.toThrow();
  });

  it('probes an embedding backend and verifies unit L2 norm', async () => {
    const spec = normalizeByomSpec(
      {
        slug: 'probe-model',
        name: 'Probe Model',
        source: { kind: 'http-openai', baseUrl: 'http://localhost:11434/v1', modelName: 'm' },
      },
      4,
    );
    const fakeBackend: EmbeddingBackend = {
      id: 'http-openai',
      device: 'cpu',
      model: spec,
      dims: 4,
      load: async () => {},
      unload: async () => {},
      embedBatch: async () => [new Float32Array([0.5, 0.5, 0.5, 0.5])],
    };

    const { result, probeVector } = await probeEmbeddingBackend(fakeBackend);
    expect(result.ok).toBe(true);
    expect(result.detectedDims).toBe(4);
    expect(result.l2Norm).toBeCloseTo(1.0, 5);
    expect(probeVector?.length).toBe(4);
  });

  it('registers, persists to models.json, exposes via HTTP API, and removes custom models', async () => {
    const cacheDir = makeTempDir('talamasca-byom-cache-');
    const pdfDir = makeTempDir('talamasca-byom-pdfs-');
    const metadataPath = path.join(cacheDir, 'metadata.json');
    writeFileSync(metadataPath, '', 'utf8');

    const service = new CatalogService({
      metadataPath,
      cacheDir,
      autoIndex: false,
      useWorker: false,
    });
    const semantic = new SemanticService({
      cacheDir,
      passageStore: service.passageStore,
      backendFactory: ({ spec }) => ({
        id: 'http-openai',
        device: 'cpu',
        model: spec,
        dims: 4,
        load: async () => {},
        unload: async () => {},
        embedBatch: async (texts) =>
          texts.map(() => new Float32Array([0.5, 0.5, 0.5, 0.5])),
      }),
    });

    // Direct SemanticService registration with live probe validation
    const probed = await semantic.registerCustomModel({
      slug: 'probed-http-model',
      name: 'Probed HTTP Model',
      source: {
        kind: 'http-openai',
        baseUrl: 'http://127.0.0.1:11434/v1',
        modelName: 'bge-m3',
      },
    });
    expect(probed.model.slug).toBe('probed-http-model');
    expect(probed.model.defaultDims).toBe(4);
    expect(probed.probe.ok).toBe(true);
    expect(probed.probe.detectedDims).toBe(4);
    expect(semantic.listModels().some((m) => m.slug === 'probed-http-model')).toBe(true);
    expect(semantic.removeCustomModel('probed-http-model')).toBe(true);

    const handler = createStandaloneFetchHandler({
      service,
      localPdfDir: pdfDir,
      assets: {},
      readAsset: async () => null,
    });

    // POST /api/semantic/models/custom (skipProbe for offline HTTP route test)
    const createRes = await handler(
      new Request('http://localhost/api/semantic/models/custom', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          slug: 'ollama-bge-m3',
          name: 'Ollama BGE-M3',
          nativeDims: 1024,
          skipProbe: true,
          source: {
            kind: 'http-openai',
            baseUrl: 'http://127.0.0.1:11434/v1',
            modelName: 'bge-m3',
          },
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      model: { slug: string; isCustom: boolean; defaultDims: number };
      probe: { ok: boolean; detectedDims: number; l2Norm: number };
    };
    expect(created.model.slug).toBe('ollama-bge-m3');
    expect(created.model.isCustom).toBe(true);
    expect(created.model.defaultDims).toBe(1024);
    expect(created.probe.ok).toBe(true);

    // Persisted in <cacheDir>/models.json
    const modelsJsonPath = path.join(cacheDir, 'models.json');
    expect(existsSync(modelsJsonPath)).toBe(true);
    const persisted = JSON.parse(readFileSync(modelsJsonPath, 'utf8')) as {
      models: Array<{ slug: string }>;
    };
    expect(persisted.models.some((m) => m.slug === 'ollama-bge-m3')).toBe(true);

    // Reloaded by a fresh ByomRegistry
    const reloadedRegistry = new ByomRegistry({
      cacheDir,
      globalModelsPath: path.join(cacheDir, 'nonexistent-global.json'),
    });
    expect(reloadedRegistry.get('ollama-bge-m3')?.name).toBe('Ollama BGE-M3');

    // DELETE /api/semantic/models/custom/:slug
    const delRes = await handler(
      new Request('http://localhost/api/semantic/models/custom/ollama-bge-m3', {
        method: 'DELETE',
      }),
    );
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as { removed: boolean };
    expect(delBody.removed).toBe(true);

    // Deleting again returns 404
    const delAgain = await handler(
      new Request('http://localhost/api/semantic/models/custom/ollama-bge-m3', {
        method: 'DELETE',
      }),
    );
    expect(delAgain.status).toBe(404);

    await semantic.dispose();
    service.dispose();
  });
});
