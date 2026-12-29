import type { ArxivPaper, PdfSource } from './types.ts';

export const GCS_BUCKET_NAME = 'arxiv-dataset';
export const GCS_BUCKET_URI = `gs://${GCS_BUCKET_NAME}`;
export const GCS_HTTP_BASE = `https://storage.googleapis.com/${GCS_BUCKET_NAME}`;
export const GCS_JSON_API_DOCS =
  'https://cloud.google.com/storage/docs/json_api/v1/buckets';
export const GCS_XML_API_DOCS =
  'https://cloud.google.com/storage/docs/xml-api/reference-methods';
export const GSUTIL_DOCS = 'https://cloud.google.com/storage/docs/gsutil';

export interface ParsedArxivId {
  kind: 'modern' | 'legacy';
  archive: string;
  yymm: string;
  fileStem: string;
  baseId: string;
  version: string | null;
}

const MODERN_ID_RE = /^(\d{4})\.(\d{4,5})(v\d+)?$/;
const LEGACY_ID_RE = /^([a-z-]+)(?:\.([A-Z]{2}))?\/(\d{7})(v\d+)?$/;

export function isValidArxivId(rawId: string): boolean {
  const id = rawId.trim();
  if (!id || id.includes('..') || id.includes('\\') || id.includes('\0')) {
    return false;
  }
  return MODERN_ID_RE.test(id) || LEGACY_ID_RE.test(id);
}

export function parseArxivId(rawId: string): ParsedArxivId | null {
  const id = rawId.trim();
  const modernMatch = MODERN_ID_RE.exec(id);
  if (modernMatch) {
    const [, yymm, seq, version] = modernMatch;
    const baseId = `${yymm}.${seq}`;
    return {
      kind: 'modern',
      archive: 'arxiv',
      yymm,
      fileStem: baseId,
      baseId,
      version: version ?? null,
    };
  }

  const legacyMatch = LEGACY_ID_RE.exec(id);
  if (legacyMatch) {
    const [, archive, subArchive, numberPart, version] = legacyMatch;
    const fullArchive = subArchive ? `${archive}.${subArchive}` : archive;
    return {
      kind: 'legacy',
      archive,
      yymm: numberPart.slice(0, 4),
      fileStem: `${archive}${numberPart}`,
      baseId: `${fullArchive}/${numberPart}`,
      version: version ?? null,
    };
  }

  return null;
}

export function getLatestVersion(
  paper: Pick<ArxivPaper, 'versions'>,
): string {
  if (!paper.versions || paper.versions.length === 0) {
    return 'v1';
  }
  return paper.versions[paper.versions.length - 1].version || 'v1';
}

export function encodeArxivIdForPath(id: string): string {
  return id
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

export function localProxyPdfUrl(
  id: string,
  options?: { source?: PdfSource; version?: string },
): string {
  const params = new URLSearchParams();
  if (options?.source) {
    params.set('source', options.source);
  }
  if (options?.version) {
    params.set('version', options.version);
  }
  const qs = params.toString();
  return `/api/pdf/${encodeArxivIdForPath(id)}${qs ? `?${qs}` : ''}`;
}

export function gcsJsonApiUrl(prefix = 'arxiv/', pageToken?: string): string {
  const params = new URLSearchParams({
    prefix,
    delimiter: '/',
    maxResults: '100',
  });
  if (pageToken) {
    params.set('pageToken', pageToken);
  }
  return `https://storage.googleapis.com/storage/v1/b/${GCS_BUCKET_NAME}/o?${params.toString()}`;
}

export function gcsXmlApiUrl(prefix = 'arxiv/'): string {
  const params = new URLSearchParams({
    prefix,
    delimiter: '/',
  });
  return `${GCS_HTTP_BASE}?${params.toString()}`;
}

export interface ArxivLinks {
  absUrl: string;
  pdfUrl: string;
  doiUrl: string | null;
  gcsPdfUri: string | null;
  gcsPdfHttpsUrl: string | null;
  gcsMonthDirUri: string | null;
  gcsObjectPrefix: string | null;
  resolvedVersion: string;
}

export function getArxivLinks(
  paper: Pick<ArxivPaper, 'id' | 'doi' | 'versions'>,
  versionOverride?: string,
): ArxivLinks {
  const parsed = parseArxivId(paper.id);
  const resolvedVersion =
    versionOverride?.trim() || parsed?.version || getLatestVersion(paper);
  const baseId = parsed?.baseId ?? paper.id.trim();
  const absUrl = `https://arxiv.org/abs/${baseId}`;
  const pdfUrl = versionOverride
    ? `https://arxiv.org/pdf/${baseId}${versionOverride}`
    : `https://arxiv.org/pdf/${paper.id.trim()}`;
  const doi = paper.doi?.trim();
  const doiUrl = doi ? `https://doi.org/${doi}` : null;

  if (!parsed) {
    return {
      absUrl,
      pdfUrl,
      doiUrl,
      gcsPdfUri: null,
      gcsPdfHttpsUrl: null,
      gcsMonthDirUri: null,
      gcsObjectPrefix: null,
      resolvedVersion,
    };
  }

  const gcsPath = `arxiv/${parsed.archive}/pdf/${parsed.yymm}/${parsed.fileStem}${resolvedVersion}.pdf`;
  const gcsMonthDir = `arxiv/${parsed.archive}/pdf/${parsed.yymm}/`;

  return {
    absUrl,
    pdfUrl,
    doiUrl,
    gcsPdfUri: `${GCS_BUCKET_URI}/${gcsPath}`,
    gcsPdfHttpsUrl: `${GCS_HTTP_BASE}/${gcsPath}`,
    gcsMonthDirUri: `${GCS_BUCKET_URI}/${gcsMonthDir}`,
    gcsObjectPrefix: gcsMonthDir,
    resolvedVersion,
  };
}

export function quoteShellArg(arg: string): string {
  const clean = arg.trim();
  if (/^[a-zA-Z0-9._/:=-]+$/.test(clean)) {
    return clean;
  }
  return `'${clean.replace(/'/g, `'\\''`)}'`;
}

export interface GsutilBuilderOptions {
  archive?: string;
  format?: 'pdf' | 'src' | 'all';
  yymm?: string;
  destDir?: string;
  parallel?: boolean;
}

export interface GsutilPreset {
  id: string;
  label: string;
  description: string;
  command: string;
}

export function buildGsutilPresets(destDir = './a_local_directory/'): GsutilPreset[] {
  const safeDest = quoteShellArg(destDir || './a_local_directory/');
  return [
    {
      id: 'list-root',
      label: 'List bucket archives',
      description: 'List top-level archive directories in gs://arxiv-dataset/arxiv/',
      command: `gsutil ls ${GCS_BUCKET_URI}/arxiv/`,
    },
    {
      id: 'pdf-2003',
      label: 'Download March 2020 PDFs',
      description: 'Mirror all PDFs submitted in March 2020 (folder 2003/).',
      command: `gsutil -m cp -r ${GCS_BUCKET_URI}/arxiv/arxiv/pdf/2003/ ${safeDest}`,
    },
    {
      id: 'all-files',
      label: 'Download full archive (1.1TB+)',
      description: 'Recursively copy all files under gs://arxiv-dataset/arxiv/.',
      command: `gsutil -m cp -r ${GCS_BUCKET_URI}/arxiv/ ${safeDest}`,
    },
  ];
}

export function buildGsutilCommand(options: GsutilBuilderOptions): string {
  const archive = (options.archive || 'arxiv').trim().replace(/[^a-z-]/g, '') || 'arxiv';
  const format = options.format ?? 'pdf';
  const yymm = (options.yymm || '').trim().replace(/\D/g, '').slice(0, 4);
  const destDir = quoteShellArg(options.destDir || './a_local_directory/');
  const parallelFlag = options.parallel === false ? '' : '-m ';

  let prefix = `arxiv/${archive}/`;
  if (format !== 'all') {
    prefix += `${format}/`;
    if (yymm.length === 4) {
      prefix += `${yymm}/`;
    }
  } else if (archive === 'arxiv') {
    prefix = 'arxiv/';
  }

  return `gsutil ${parallelFlag}cp -r ${GCS_BUCKET_URI}/${prefix} ${destDir}`;
}

export function buildGsutilPrefix(options: Pick<GsutilBuilderOptions, 'archive' | 'format' | 'yymm'>): string {
  const archive = (options.archive || 'arxiv').trim().replace(/[^a-z-]/g, '') || 'arxiv';
  const format = options.format ?? 'pdf';
  const yymm = (options.yymm || '').trim().replace(/\D/g, '').slice(0, 4);

  if (format === 'all' && archive === 'arxiv') {
    return 'arxiv/';
  }
  let prefix = `arxiv/${archive}/`;
  if (format !== 'all') {
    prefix += `${format}/`;
    if (yymm.length === 4) {
      prefix += `${yymm}/`;
    }
  }
  return prefix;
}

export function buildBulkUriList(
  papers: ReadonlyArray<Pick<ArxivPaper, 'id' | 'doi' | 'versions'>>,
): string {
  const uris: string[] = [];
  const seen = new Set<string>();
  for (const paper of papers) {
    const uri = getArxivLinks(paper).gcsPdfUri;
    if (uri && !seen.has(uri)) {
      seen.add(uri);
      uris.push(uri);
    }
  }
  return uris.join('\n');
}

export function buildBulkGsutilScript(
  papers: ReadonlyArray<Pick<ArxivPaper, 'id' | 'doi' | 'versions'>>,
  destDir = './a_local_directory/',
): string {
  const safeDest = quoteShellArg(destDir || './a_local_directory/');
  const uriList = buildBulkUriList(papers);
  if (!uriList) {
    return `# No valid arXiv IDs selected.\n# Example:\n# gsutil -m cp -r ${GCS_BUCKET_URI}/arxiv/arxiv/pdf/2003/ ${safeDest}\n`;
  }
  return [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '',
    `DEST_DIR=${safeDest}`,
    'mkdir -p "$DEST_DIR"',
    '',
    `gsutil -m cp -I "$DEST_DIR" << 'EOF'`,
    uriList,
    'EOF',
    '',
  ].join('\n');
}

export function normalizeYearMonthFilter(raw?: string): {
  yearMonth: string | null;
  yymm: string | null;
} {
  const value = (raw || '').trim();
  if (!value) {
    return { yearMonth: null, yymm: null };
  }
  const isoMatch = /^(\d{4})-(\d{2})$/.exec(value);
  if (isoMatch) {
    return {
      yearMonth: `${isoMatch[1]}-${isoMatch[2]}`,
      yymm: `${isoMatch[1].slice(2)}${isoMatch[2]}`,
    };
  }
  const yymmMatch = /^(\d{2})(\d{2})$/.exec(value);
  if (yymmMatch) {
    const yy = Number(yymmMatch[1]);
    const yyyy = yy >= 90 ? `19${yymmMatch[1]}` : `20${yymmMatch[1]}`;
    return {
      yearMonth: `${yyyy}-${yymmMatch[2]}`,
      yymm: value,
    };
  }
  return { yearMonth: null, yymm: null };
}
