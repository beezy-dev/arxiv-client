import { describe, expect, it } from 'vitest';
import {
  buildBulkGsutilScript,
  buildBulkUriList,
  buildGsutilCommand,
  buildGsutilPrefix,
  buildGsutilPresets,
  gcsJsonApiUrl,
  gcsXmlApiUrl,
  getArxivLinks,
  isValidArxivId,
  normalizeYearMonthFilter,
  parseArxivId,
} from '../gcs-utils.ts';

describe('gcs-utils', () => {
  it('validates modern and legacy arXiv IDs and rejects traversal', () => {
    expect(isValidArxivId('0704.0001')).toBe(true);
    expect(isValidArxivId('2511.05569v2')).toBe(true);
    expect(isValidArxivId('gr-qc/9801108')).toBe(true);
    expect(isValidArxivId('supr-con/9609002v1')).toBe(true);
    expect(isValidArxivId('math.CO/0601001')).toBe(true);

    expect(isValidArxivId('')).toBe(false);
    expect(isValidArxivId('../etc/passwd')).toBe(false);
    expect(isValidArxivId('https://evil.example/file.pdf')).toBe(false);
    expect(isValidArxivId('0704.0001/../../secret')).toBe(false);
  });

  it('parses modern and legacy arXiv IDs correctly', () => {
    expect(parseArxivId('0704.0001')).toEqual({
      kind: 'modern',
      archive: 'arxiv',
      yymm: '0704',
      fileStem: '0704.0001',
      baseId: '0704.0001',
      version: null,
    });
    expect(parseArxivId('2003.12345v3')).toEqual({
      kind: 'modern',
      archive: 'arxiv',
      yymm: '2003',
      fileStem: '2003.12345',
      baseId: '2003.12345',
      version: 'v3',
    });
    expect(parseArxivId('gr-qc/9801108')).toEqual({
      kind: 'legacy',
      archive: 'gr-qc',
      yymm: '9801',
      fileStem: 'gr-qc9801108',
      baseId: 'gr-qc/9801108',
      version: null,
    });
  });

  it('builds arXiv, DOI, and GCS links using latest version', () => {
    const links = getArxivLinks({
      id: '0704.0001',
      doi: '10.1103/PhysRevD.76.013009',
      versions: [
        { version: 'v1', created: 'Mon, 2 Apr 2007 19:18:42 GMT' },
        { version: 'v2', created: 'Tue, 24 Jul 2007 20:10:27 GMT' },
      ],
    });
    expect(links.absUrl).toBe('https://arxiv.org/abs/0704.0001');
    expect(links.pdfUrl).toBe('https://arxiv.org/pdf/0704.0001');
    expect(links.doiUrl).toBe('https://doi.org/10.1103/PhysRevD.76.013009');
    expect(links.gcsPdfUri).toBe(
      'gs://arxiv-dataset/arxiv/arxiv/pdf/0704/0704.0001v2.pdf',
    );
    expect(links.gcsPdfHttpsUrl).toBe(
      'https://storage.googleapis.com/arxiv-dataset/arxiv/arxiv/pdf/0704/0704.0001v2.pdf',
    );
  });

  it('builds legacy GCS URLs properly', () => {
    const links = getArxivLinks({
      id: 'supr-con/9609002',
      doi: null,
      versions: [{ version: 'v1', created: 'Tue, 3 Sep 1996 14:08:26 GMT' }],
    });
    expect(links.gcsPdfUri).toBe(
      'gs://arxiv-dataset/arxiv/supr-con/pdf/9609/supr-con9609002v1.pdf',
    );
    expect(links.doiUrl).toBeNull();
  });

  it('generates gsutil presets, custom commands, and API URLs', () => {
    const presets = buildGsutilPresets('./downloads/');
    expect(presets.length).toBe(3);
    expect(presets[0].command).toBe('gsutil ls gs://arxiv-dataset/arxiv/');
    expect(presets[1].command).toBe(
      'gsutil -m cp -r gs://arxiv-dataset/arxiv/arxiv/pdf/2003/ ./downloads/',
    );

    expect(
      buildGsutilCommand({
        archive: 'arxiv',
        format: 'pdf',
        yymm: '2003',
        destDir: './my folder/',
        parallel: true,
      }),
    ).toBe(
      "gsutil -m cp -r gs://arxiv-dataset/arxiv/arxiv/pdf/2003/ './my folder/'",
    );

    expect(
      buildGsutilPrefix({ archive: 'arxiv', format: 'pdf', yymm: '2003' }),
    ).toBe('arxiv/arxiv/pdf/2003/');

    expect(gcsJsonApiUrl('arxiv/arxiv/pdf/2003/')).toContain(
      'https://storage.googleapis.com/storage/v1/b/arxiv-dataset/o?',
    );
    expect(gcsXmlApiUrl('arxiv/')).toContain(
      'https://storage.googleapis.com/arxiv-dataset?',
    );
  });

  it('generates deduplicated bulk URI list and bash script', () => {
    const papers = [
      {
        id: '0704.0001',
        doi: null,
        versions: [{ version: 'v2', created: '' }],
      },
      {
        id: '0704.0001',
        doi: null,
        versions: [{ version: 'v2', created: '' }],
      },
      {
        id: 'gr-qc/9801108',
        doi: null,
        versions: [{ version: 'v1', created: '' }],
      },
    ];
    const uris = buildBulkUriList(papers);
    expect(uris.split('\n')).toEqual([
      'gs://arxiv-dataset/arxiv/arxiv/pdf/0704/0704.0001v2.pdf',
      'gs://arxiv-dataset/arxiv/gr-qc/pdf/9801/gr-qc9801108v1.pdf',
    ]);

    const script = buildBulkGsutilScript(papers, './out/');
    expect(script).toContain('#!/usr/bin/env bash');
    expect(script).toContain('gsutil -m cp -I "$DEST_DIR" << \'EOF\'');
    expect(script).toContain('0704.0001v2.pdf');
  });

  it('normalizes YYYY-MM and YYMM filters', () => {
    expect(normalizeYearMonthFilter('2020-03')).toEqual({
      yearMonth: '2020-03',
      yymm: '2003',
    });
    expect(normalizeYearMonthFilter('2003')).toEqual({
      yearMonth: '2020-03',
      yymm: '2003',
    });
    expect(normalizeYearMonthFilter('9801')).toEqual({
      yearMonth: '1998-01',
      yymm: '9801',
    });
  });
});
