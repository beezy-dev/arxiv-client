import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PassageStore } from '../passage-store.ts';
import { OcrService, resolveChatCompletionsEndpoint } from '../ocr-service.ts';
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

describe('Phase 6: Local OCR workspace & sidecar indexing', () => {
  it('resolves chat completions endpoint URLs', () => {
    expect(resolveChatCompletionsEndpoint('http://127.0.0.1:11434')).toBe(
      'http://127.0.0.1:11434/v1/chat/completions',
    );
    expect(resolveChatCompletionsEndpoint('http://127.0.0.1:11434/v1/')).toBe(
      'http://127.0.0.1:11434/v1/chat/completions',
    );
    expect(resolveChatCompletionsEndpoint('https://api.example.com/v1/chat/completions')).toBe(
      'https://api.example.com/v1/chat/completions',
    );
  });

  it('persists OCR settings and rejects runPageOcr when provider is manual', async () => {
    const dir = makeTempDir('talamasca-ocr-');
    const passageStore = new PassageStore(path.join(dir, 'passages.db'));
    const ocr = new OcrService({
      cacheDir: dir,
      localPdfDir: path.join(dir, 'pdfs'),
      passageStore,
      env: { TEST_VISION_KEY: 'vision-secret' },
    });

    expect(ocr.getSettings().provider).toBe('manual');
    await expect(
      ocr.runPageOcr({ imageDataUrl: 'data:image/png;base64,AAAA' }),
    ).rejects.toThrow(/No OCR vision endpoint is enabled/i);

    const updated = ocr.updateSettings({
      provider: 'http-openai',
      baseUrl: 'http://127.0.0.1:11434/v1',
      modelName: 'qwen2.5vl',
      apiKeyEnv: 'TEST_VISION_KEY',
    });
    expect(updated.provider).toBe('http-openai');
    expect(existsSync(ocr.settingsPath)).toBe(true);

    let capturedAuth: string | null = null;
    const result = await ocr.runPageOcr({
      imageDataUrl: 'data:image/png;base64,AAAA',
      fetchImpl: async (_url, init) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        capturedAuth = headers.Authorization ?? null;
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: '## Theorem 1\n\n$$E = mc^2$$' } }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      },
    });
    expect(capturedAuth).toBe('Bearer vision-secret');
    expect(result.markdown).toBe('## Theorem 1\n\n$$E = mc^2$$');
    expect(result.modelName).toBe('qwen2.5vl');

    passageStore.close();
  });

  it('saves OCR transcript to <stem>.md sidecar alongside local PDF and indexes into PassageStore FTS5', () => {
    const dir = makeTempDir('talamasca-ocr-save-');
    const pdfDir = path.join(dir, 'pdfs');
    mkdirSync(path.join(pdfDir, 'arxiv', 'pdf', '2401'), { recursive: true });
    const fakePdfPath = path.join(pdfDir, 'arxiv', 'pdf', '2401', '2401.12345v1.pdf');
    writeFileSync(fakePdfPath, '%PDF-1.4\n', 'utf8');

    const passageStore = new PassageStore(path.join(dir, 'passages.db'));
    const ocr = new OcrService({
      cacheDir: dir,
      localPdfDir: pdfDir,
      passageStore,
    });

    const saved = ocr.savePageTranscript({
      catalogueId: 'arxiv',
      itemId: '2401.12345',
      version: 'v1',
      pageNum: 2,
      markdown:
        '## Scanned Derivation\n\nWe prove that the quantum entanglement entropy scales as $$S = \\alpha \\log L$$.',
    });

    expect(saved.saved).toBe(true);
    expect(saved.chunksIndexed).toBeGreaterThan(0);
    expect(saved.sidecarPath).toBe(
      path.join(pdfDir, 'arxiv', 'pdf', '2401', '2401.12345v1.md'),
    );
    expect(existsSync(saved.sidecarPath)).toBe(true);
    expect(readFileSync(saved.sidecarPath, 'utf8')).toContain('quantum entanglement entropy');

    // Immediately searchable in PassageStore FTS5
    const search = passageStore.searchPassages({ q: 'entanglement entropy' });
    expect(search.total).toBeGreaterThan(0);
    expect(search.items[0].itemId).toBe('2401.12345');
    expect(search.items[0].pageNum).toBe(2);

    // Document markdown reflects the saved page with lowText = false
    const doc = passageStore.getDocumentMarkdown('arxiv', '2401.12345', 'v1');
    expect(doc?.pages.find((p) => p.pageNum === 2)?.lowText).toBe(false);

    passageStore.close();
  });

  it('serves /api/ocr/settings and /api/ocr/save via standalone handler', async () => {
    const dir = makeTempDir('talamasca-ocr-http-');
    const pdfDir = path.join(dir, 'pdfs');
    mkdirSync(pdfDir, { recursive: true });
    const metadataPath = path.join(dir, 'metadata.json');
    writeFileSync(metadataPath, '', 'utf8');

    const service = new CatalogService({
      metadataPath,
      cacheDir: dir,
      autoIndex: false,
      useWorker: false,
    });

    const handler = createStandaloneFetchHandler({
      service,
      localPdfDir: pdfDir,
      assets: {},
      readAsset: async () => null,
    });

    const getRes = await handler(new Request('http://localhost/api/ocr/settings'));
    expect(getRes.status).toBe(200);
    const initial = (await getRes.json()) as { provider: string };
    expect(initial.provider).toBe('manual');

    // Calling /api/ocr/run while provider is manual returns 400 (client config error)
    const manualRunRes = await handler(
      new Request('http://localhost/api/ocr/run', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: 'data:image/png;base64,AAAA' }),
      }),
    );
    expect(manualRunRes.status).toBe(400);

    const postRes = await handler(
      new Request('http://localhost/api/ocr/settings', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          provider: 'http-openai',
          baseUrl: 'http://127.0.0.1:11434/v1',
          modelName: 'llava',
        }),
      }),
    );
    expect(postRes.status).toBe(200);
    const updated = (await postRes.json()) as { provider: string; modelName: string };
    expect(updated.provider).toBe('http-openai');
    expect(updated.modelName).toBe('llava');

    const saveRes = await handler(
      new Request('http://localhost/api/ocr/save', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          catalogueId: 'arxiv',
          itemId: '2501.00001',
          version: 'v1',
          pageNum: 1,
          markdown: 'Transcribed gravitational wave chirp equation.',
        }),
      }),
    );
    expect(saveRes.status).toBe(200);
    const saved = (await saveRes.json()) as { saved: boolean; chunksIndexed: number };
    expect(saved.saved).toBe(true);
    expect(saved.chunksIndexed).toBeGreaterThan(0);

    service.dispose();
  });
});
