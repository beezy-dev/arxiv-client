import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseArxivId } from '../gcs-utils.ts';
import {
  extractLocalPdfPageText,
  PdfNotDownloadedError,
} from '../pdf-reader-server.ts';

function buildMinimalPdf(lines: string[]): Buffer {
  const ops = ['BT', '/F1 12 Tf', '72 720 Td', '16 TL'];
  for (let i = 0; i < lines.length; i += 1) {
    const escaped = lines[i]
      .replace(/\\/g, '\\\\')
      .replace(/\(/g, '\\(')
      .replace(/\)/g, '\\)');
    if (i === 0) {
      ops.push(`(${escaped}) Tj`);
    } else {
      ops.push(`T* (${escaped}) Tj`);
    }
  }
  ops.push('ET');
  const streamContent = ops.join('\n');
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(streamContent, 'utf8')} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  const header = '%PDF-1.4\n';
  const offsets: number[] = [0];
  let body = header;
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, 'utf8'));
    body += obj;
  }

  const xrefStart = Buffer.byteLength(body, 'utf8');
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }

  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(body + xref + trailer, 'utf8');
}

describe('pdf-reader-server', () => {
  let pdfDir = '';

  beforeEach(() => {
    pdfDir = mkdtempSync(path.join(tmpdir(), 'arxiv-pdf-reader-'));
  });

  afterEach(() => {
    rmSync(pdfDir, { recursive: true, force: true });
  });

  function writeLocalPdf(id: string, version: string, lines: string[]): void {
    const parsed = parseArxivId(id);
    if (!parsed) throw new Error(`Invalid id ${id}`);
    const relPath = path.join(
      'arxiv',
      parsed.archive,
      'pdf',
      parsed.yymm,
      `${parsed.fileStem}${version}.pdf`,
    );
    const fullPath = path.join(pdfDir, relPath);
    mkdirSync(path.dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, buildMinimalPdf(lines));
  }

  it('extracts text and supports charOffset/maxChars continuation', async () => {
    const lines = [
      'Hello Quantum Diphoton World',
      ...Array.from(
        { length: 6 },
        (_, i) => `Line ${i + 1}: perturbative QCD differential calculation`,
      ),
    ];
    writeLocalPdf('0704.0001', 'v1', lines);

    const first = await extractLocalPdfPageText({
      id: '0704.0001',
      localPdfDir: pdfDir,
      version: 'v1',
      page: 1,
      maxChars: 100,
    });
    expect(first.totalPages).toBe(1);
    expect(first.page).toBe(1);
    expect(first.version).toBe('v1');
    expect(first.text).toContain('Hello Quantum Diphoton World');
    expect(first.truncated).toBe(true);
    expect(first.nextOffset).toBe(100);

    const second = await extractLocalPdfPageText({
      id: '0704.0001',
      localPdfDir: pdfDir,
      version: 'v1',
      page: 1,
      maxChars: 500,
      charOffset: first.nextOffset ?? 0,
    });
    expect(second.text.length).toBeGreaterThan(0);
    expect(second.truncated).toBe(false);
    expect(second.nextOffset).toBeNull();
    expect(`${first.text}${second.text}`).toContain('perturbative QCD');
  });

  it('throws PdfNotDownloadedError when PDF is absent', async () => {
    await expect(
      extractLocalPdfPageText({
        id: '0704.0001',
        localPdfDir: pdfDir,
        version: 'v1',
        page: 1,
      }),
    ).rejects.toThrow(PdfNotDownloadedError);
  });

  it('throws on out-of-range page numbers', async () => {
    writeLocalPdf('0704.0001', 'v1', ['Single page sample']);
    await expect(
      extractLocalPdfPageText({
        id: '0704.0001',
        localPdfDir: pdfDir,
        version: 'v1',
        page: 2,
      }),
    ).rejects.toThrow(/out of range/i);
  });
});
