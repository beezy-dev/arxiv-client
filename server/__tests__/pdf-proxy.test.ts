import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  downloadAndSavePdf,
  fetchPdfBuffer,
  findLocalPdfPath,
  getLocalPdfStatus,
  InvalidArxivIdError,
  readLocalPdfBuffer,
  resolveUpstreamPdfUrls,
} from '../pdf-proxy.ts';

describe('pdf-proxy', () => {
  let tempDir = '';

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'arxiv-pdf-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('rejects invalid or traversal IDs (SSRF / path traversal protection)', () => {
    expect(() => resolveUpstreamPdfUrls('../secret')).toThrow(
      InvalidArxivIdError,
    );
    expect(() => resolveUpstreamPdfUrls('http://127.0.0.1/test')).toThrow(
      InvalidArxivIdError,
    );
    expect(() => getLocalPdfStatus('../secret', tempDir)).toThrow(
      InvalidArxivIdError,
    );
  });

  it('resolves allowlisted upstream URLs for modern and legacy IDs', () => {
    const autoUrls = resolveUpstreamPdfUrls('0704.0001', {
      source: 'auto',
      version: 'v2',
    });
    expect(autoUrls).toEqual([
      { source: 'arxiv', url: 'https://arxiv.org/pdf/0704.0001v2.pdf' },
      {
        source: 'gcs',
        url: 'https://storage.googleapis.com/arxiv-dataset/arxiv/arxiv/pdf/0704/0704.0001v2.pdf',
      },
    ]);

    const gcsOnly = resolveUpstreamPdfUrls('gr-qc/9801108', {
      source: 'gcs',
      version: 'v1',
    });
    expect(gcsOnly).toEqual([
      {
        source: 'gcs',
        url: 'https://storage.googleapis.com/arxiv-dataset/arxiv/gr-qc/pdf/9801/gr-qc9801108v1.pdf',
      },
    ]);
  });

  it('finds locally downloaded gsutil PDFs safely inside ARXIV_PDF_DIR', () => {
    const localFile = path.join(
      tempDir,
      'arxiv',
      'arxiv',
      'pdf',
      '2003',
      '2003.00001v1.pdf',
    );
    mkdirSync(path.dirname(localFile), { recursive: true });
    writeFileSync(localFile, Buffer.from('%PDF-1.5 local test'));

    expect(findLocalPdfPath('2003.00001', tempDir, 'v1')).toBe(localFile);
    expect(findLocalPdfPath('../etc/passwd', tempDir)).toBeNull();
  });

  it('reports local status and reads local PDF without hitting network', async () => {
    const missingStatus = getLocalPdfStatus('2003.00001', tempDir, 'v1');
    expect(missingStatus).toEqual({
      id: '2003.00001',
      version: 'v1',
      downloaded: false,
      sizeBytes: null,
      relativePath: null,
    });
    expect(await readLocalPdfBuffer('2003.00001', tempDir, 'v1')).toBeNull();

    const localFile = path.join(tempDir, '2003.00001v1.pdf');
    const payload = Buffer.from('%PDF-1.7 local');
    writeFileSync(localFile, payload);

    const presentStatus = getLocalPdfStatus('2003.00001', tempDir, 'v1');
    expect(presentStatus).toEqual({
      id: '2003.00001',
      version: 'v1',
      downloaded: true,
      sizeBytes: payload.byteLength,
      relativePath: '2003.00001v1.pdf',
      source: 'local',
    });

    const localBuf = await readLocalPdfBuffer('2003.00001', tempDir, 'v1');
    expect(localBuf?.source).toBe('local');
    expect(localBuf?.buffer.byteLength).toBe(payload.byteLength);

    const fakeFetch = vi.fn();
    const res = await fetchPdfBuffer(
      '2003.00001',
      { localPdfDir: tempDir, version: 'v1' },
      fakeFetch as unknown as typeof fetch,
    );
    expect(res.source).toBe('local');
    expect(fakeFetch).not.toHaveBeenCalled();
  });

  it('downloads and stores PDF locally once, then reuses local copy without fetching again', async () => {
    const fakePdf = Buffer.from('%PDF-1.6 saved locally');
    const fakeFetch = vi.fn().mockResolvedValueOnce(
      new Response(fakePdf, {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      }),
    );

    const saved = await downloadAndSavePdf(
      '0704.0001',
      { localPdfDir: tempDir, source: 'arxiv', version: 'v2' },
      fakeFetch as unknown as typeof fetch,
    );
    expect(saved).toEqual({
      id: '0704.0001',
      version: 'v2',
      downloaded: true,
      sizeBytes: fakePdf.byteLength,
      relativePath: 'arxiv/arxiv/pdf/0704/0704.0001v2.pdf',
      source: 'arxiv',
    });
    expect(fakeFetch).toHaveBeenCalledTimes(1);

    const cached = await downloadAndSavePdf(
      '0704.0001',
      { localPdfDir: tempDir, source: 'arxiv', version: 'v2' },
      fakeFetch as unknown as typeof fetch,
    );
    expect(cached.downloaded).toBe(true);
    expect(cached.source).toBe('local');
    expect(fakeFetch).toHaveBeenCalledTimes(1);
  });

  it('falls back from arXiv to GCS when arXiv fails and rejects non-PDF payloads', async () => {
    const fakePdf = Buffer.from('%PDF-1.4 fake document');
    const fakeFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('not found', { status: 404 }))
      .mockResolvedValueOnce(
        new Response(fakePdf, {
          status: 200,
          headers: { 'content-type': 'application/pdf' },
        }),
      );

    const res = await fetchPdfBuffer(
      '0704.0001',
      { source: 'auto', version: 'v1' },
      fakeFetch as unknown as typeof fetch,
    );
    expect(res.source).toBe('gcs');
    expect(res.buffer.byteLength).toBe(fakePdf.byteLength);

    const htmlFetch = vi.fn().mockResolvedValue(
      new Response('<html>captcha</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    );
    await expect(
      fetchPdfBuffer(
        '0704.0001',
        { source: 'arxiv' },
        htmlFetch as unknown as typeof fetch,
      ),
    ).rejects.toThrow(/not a valid PDF/);
  });
});
