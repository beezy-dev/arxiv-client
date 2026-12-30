import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CatalogService } from '../catalog-service.ts';
import { parseArxivId } from '../gcs-utils.ts';
import { InvalidArxivIdError } from '../pdf-proxy.ts';

function buildMultiPagePdf(pages: string[][]): Buffer {
  const objects: string[] = [];
  const pageObjNums: number[] = [];
  const fontObjNum = 3 + pages.length * 2;

  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  // Placeholder for Pages object (index 1)
  objects.push('');

  for (let i = 0; i < pages.length; i += 1) {
    const pageObjNum = 3 + i * 2;
    const contentObjNum = pageObjNum + 1;
    pageObjNums.push(pageObjNum);

    const ops = ['BT', '/F1 11 Tf', '54 740 Td', '14 TL'];
    pages[i].forEach((line, lineIdx) => {
      const escaped = line
        .replace(/\\/g, '\\\\')
        .replace(/\(/g, '\\(')
        .replace(/\)/g, '\\)');
      ops.push(lineIdx === 0 ? `(${escaped}) Tj` : `T* (${escaped}) Tj`);
    });
    ops.push('ET');
    const stream = ops.join('\n');

    objects.push(
      `${pageObjNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentObjNum} 0 R /Resources << /Font << /F1 ${fontObjNum} 0 R >> >> >>\nendobj\n`,
    );
    objects.push(
      `${contentObjNum} 0 obj\n<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream\nendobj\n`,
    );
  }

  objects[1] = `2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pages.length} >>\nendobj\n`;
  objects.push(
    `${fontObjNum} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`,
  );

  let body = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, 'utf8'));
    body += obj;
  }

  const xrefStart = Buffer.byteLength(body, 'utf8');
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }

  return Buffer.from(
    `${body}${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`,
    'utf8',
  );
}

describe('pdf-indexer and canonical passage store', () => {
  let tempDir = '';
  let sourcePath = '';
  let cacheDir = '';
  let pdfDir = '';
  let service: CatalogService;

  function writePdf(id: string, version: string, pages: string[][]): void {
    const parsed = parseArxivId(id)!;
    const fullPath = path.join(
      pdfDir,
      'arxiv',
      parsed.archive,
      'pdf',
      parsed.yymm,
      `${parsed.fileStem}${version}.pdf`,
    );
    mkdirSync(path.dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, buildMultiPagePdf(pages));
  }

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'arxiv-passages-'));
    cacheDir = path.join(tempDir, 'cache');
    pdfDir = path.join(cacheDir, 'pdfs');
    sourcePath = path.join(tempDir, 'snapshot.json');
    writeFileSync(
      sourcePath,
      [
        {
          id: '0704.0001',
          submitter: 'Pavel Nadolsky',
          authors: 'C. Balázs, E. L. Berger, P. M. Nadolsky',
          title: 'Prompt diphoton production',
          comments: '3 pages',
          'journal-ref': null,
          doi: null,
          'report-no': null,
          categories: 'hep-ph',
          license: null,
          abstract: 'A short overview without body keywords.',
          versions: [
            { version: 'v1', created: 'Mon, 2 Apr 2007 19:18:42 GMT' },
            { version: 'v2', created: 'Tue, 24 Jul 2007 20:10:27 GMT' },
          ],
          update_date: '2008-11-26',
        },
        {
          id: '2612.00001',
          submitter: 'Alice Smith',
          authors: 'Alice Smith',
          title: 'Neural Scaling Notes',
          comments: null,
          'journal-ref': null,
          doi: null,
          'report-no': null,
          categories: 'cs.LG',
          license: null,
          abstract: 'Scaling behavior of neural networks.',
          versions: [{ version: 'v1', created: 'Thu, 24 Dec 2026 12:00:00 GMT' }],
          update_date: '2026-12-25',
        },
      ]
        .map((p) => JSON.stringify(p))
        .join('\n') + '\n',
      'utf8',
    );
    service = new CatalogService({
      metadataPath: sourcePath,
      cacheDir,
      localPdfDir: pdfDir,
      autoIndex: false,
      useWorker: false,
    });
  });

  afterEach(async () => {
    await service.dispose();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('indexes multi-page PDF with canonical keys, detects low-text pages, and returns Markdown', async () => {
    const page1 = [
      'Abstract',
      'This introduction discusses experimental setup and baseline measurements in detail.',
      'We keep this opening page identical across versions to verify content-key deduplication.',
    ];
    const page2 = [
      '1 Methods',
      'We evaluate gluon fusion threshold resummation across collider energy regimes.',
      'Results confirm improved perturbative stability for differential spectra.',
    ];
    const page3 = ['Fig. 1']; // low text (< 80 non-ws chars)

    writePdf('0704.0001', 'v1', [page1, page2, page3]);

    const resV1 = await service.indexLocalPdf('0704.0001', 'v1');
    expect(resV1).not.toBeNull();
    expect(resV1?.catalogueId).toBe('arxiv');
    expect(resV1?.canonicalId).toBe('arxiv:0704.0001');
    expect(resV1?.pageCount).toBe(3);
    expect(resV1?.lowTextPages).toBe(1);
    expect(resV1?.newChunks).toBeGreaterThanOrEqual(2);

    // Search body text absent from title/abstract
    const hits = service.searchPassages({ q: 'resummation' });
    expect(hits.total).toBe(1);
    expect(hits.items[0].catalogueId).toBe('arxiv');
    expect(hits.items[0].itemId).toBe('0704.0001');
    expect(hits.items[0].canonicalId).toBe('arxiv:0704.0001');
    expect(hits.items[0].pageNum).toBe(2);
    expect(hits.items[0].snippet.toLowerCase()).toContain('resummation');

    // Catalogue query with downloadedOnly finds paper via body text and attaches matchedPassages
    const catalogRes = await service.queryPapers({
      q: 'resummation',
      downloadedOnly: true,
    });
    expect(catalogRes.total).toBe(1);
    expect(catalogRes.items[0].id).toBe('0704.0001');
    expect(catalogRes.matchedPassages?.['0704.0001']?.[0].pageNum).toBe(2);

    // Document Markdown endpoint returns structured pages + fullMarkdown
    const md = await service.getDocumentMarkdown('0704.0001', 'v1');
    expect(md).not.toBeNull();
    expect(md?.canonicalId).toBe('arxiv:0704.0001');
    expect(md?.pageCount).toBe(3);
    expect(md?.pages[0].markdown).toContain('### Abstract');
    expect(md?.pages[1].markdown).toContain('### 1 Methods');
    expect(md?.pages[2].lowText).toBe(true);
    expect(md?.fullMarkdown).toContain('## Page 2');

    // Re-index v2 with unchanged page 1 and edited page 2 -> reuses page 1 chunk
    const page2v2 = [
      '1 Methods',
      'Updated analysis of top-quark pair production and electroweak corrections.',
    ];
    writePdf('0704.0001', 'v2', [page1, page2v2, page3]);

    const resV2 = await service.indexLocalPdf('0704.0001', 'v2');
    expect(resV2?.reusedChunks).toBeGreaterThanOrEqual(1);
    expect(resV2?.newChunks).toBeGreaterThanOrEqual(1);
  });

  it('keeps queryPapers responsive while cooperative PDF indexing queue runs', async () => {
    writePdf('0704.0001', 'v1', [
      ['Page one alpha'],
      ['Page two beta'],
      ['Page three gamma'],
    ]);
    service.enqueuePdfIndex('0704.0001', 'v1');

    const [queryRes] = await Promise.all([
      service.queryPapers({ pageSize: 10 }),
      service.waitForPassageIndexer(),
    ]);
    expect(queryRes.items.length).toBe(2);
    expect(service.getPassageStatus().indexedFiles).toBe(1);
  });

  it('paginates merged metadata and PDF body-text hits under downloadedOnly', async () => {
    // 0704.0001 has "diphoton" in metadata title; 2612.00001 has it only in PDF body
    writePdf('0704.0001', 'v1', [['Overview of prompt diphoton analysis.']]);
    writePdf('2612.00001', 'v1', [['Scaling notes also mentioning diphoton baselines.']]);
    await service.indexLocalPdf('0704.0001', 'v1');
    await service.indexLocalPdf('2612.00001', 'v1');

    const page1 = await service.queryPapers({
      q: 'diphoton',
      downloadedOnly: true,
      page: 1,
      pageSize: 1,
    });
    expect(page1.total).toBe(2);
    expect(page1.items.map((p) => p.id)).toEqual(['0704.0001']);
    expect(page1.hasMore).toBe(true);

    const page2 = await service.queryPapers({
      q: 'diphoton',
      downloadedOnly: true,
      page: 2,
      pageSize: 1,
    });
    expect(page2.total).toBe(2);
    expect(page2.items.map((p) => p.id)).toEqual(['2612.00001']);
    expect(page2.hasMore).toBe(false);
    expect(page2.matchedPassages?.['2612.00001']?.length).toBe(1);
  });

  it('prunes orphaned chunks and FTS rows when a document version is replaced', async () => {
    writePdf('0704.0001', 'v1', [['Original obsoletekeywordalpha paragraph text.']]);
    await service.indexLocalPdf('0704.0001', 'v1', { force: true });
    expect(service.searchPassages({ q: 'obsoletekeywordalpha' }).total).toBe(1);
    expect(service.getPassageStatus().totalChunks).toBe(1);

    writePdf('0704.0001', 'v1', [['Completely replaced freshkeywordbeta paragraph text.']]);
    await service.indexLocalPdf('0704.0001', 'v1', { force: true });
    expect(service.searchPassages({ q: 'obsoletekeywordalpha' }).total).toBe(0);
    expect(service.searchPassages({ q: 'freshkeywordbeta' }).total).toBe(1);
    expect(service.getPassageStatus().totalChunks).toBe(1);
  });

  it('rejects invalid arXiv IDs in getDocumentMarkdown', async () => {
    await expect(
      service.getDocumentMarkdown('../etc/passwd'),
    ).rejects.toThrow(InvalidArxivIdError);
  });
});
