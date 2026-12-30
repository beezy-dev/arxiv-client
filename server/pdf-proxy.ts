import { existsSync, readdirSync, statSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { LocalPdfStatus, PdfSource } from './types.ts';
import {
  GCS_HTTP_BASE,
  isValidArxivId,
  parseArxivId,
} from './gcs-utils.ts';

export class InvalidArxivIdError extends Error {
  constructor(id: string) {
    super(`Invalid arXiv identifier: ${id}`);
    this.name = 'InvalidArxivIdError';
  }
}

export interface PdfFetchResult {
  buffer: Uint8Array;
  source: 'local' | 'arxiv' | 'gcs';
  upstreamUrl: string;
}

export interface ResolvePdfOptions {
  source?: PdfSource;
  version?: string;
}

function normalizeVersion(version?: string): string | null {
  if (!version) return null;
  const trimmed = version.trim();
  return /^v\d+$/.test(trimmed) ? trimmed : null;
}

export function resolveUpstreamPdfUrls(
  rawId: string,
  options: ResolvePdfOptions = {},
): Array<{ source: 'arxiv' | 'gcs'; url: string }> {
  const id = rawId.trim();
  if (!isValidArxivId(id)) {
    throw new InvalidArxivIdError(id);
  }
  const parsed = parseArxivId(id);
  if (!parsed) {
    throw new InvalidArxivIdError(id);
  }

  const requestedVersion = normalizeVersion(options.version) ?? parsed.version;
  const arxivIdWithVersion = requestedVersion
    ? `${parsed.baseId}${requestedVersion}`
    : parsed.baseId;
  const gcsVersion = requestedVersion ?? 'v1';

  const arxivCandidate = {
    source: 'arxiv' as const,
    url: `https://arxiv.org/pdf/${arxivIdWithVersion}.pdf`,
  };
  const gcsCandidate = {
    source: 'gcs' as const,
    url: `${GCS_HTTP_BASE}/arxiv/${parsed.archive}/pdf/${parsed.yymm}/${parsed.fileStem}${gcsVersion}.pdf`,
  };

  const mode = options.source ?? 'auto';
  if (mode === 'arxiv') return [arxivCandidate];
  if (mode === 'gcs') return [gcsCandidate];
  return requestedVersion ? [arxivCandidate, gcsCandidate] : [arxivCandidate, gcsCandidate];
}

export function parseArxivIdFromPdfPath(
  filePath: string,
  rootDir?: string,
): string | null {
  const baseName = path.basename(filePath);
  if (!baseName.toLowerCase().endsWith('.pdf') || baseName.includes('.tmp-')) {
    return null;
  }

  const modernMatch = /^(\d{4}\.\d{4,5})(?:v\d+)?\.pdf$/i.exec(baseName);
  if (modernMatch && isValidArxivId(modernMatch[1])) {
    return modernMatch[1];
  }

  const legacyPrefixedMatch = /^([a-z-]+)(\d{7})(?:v\d+)?\.pdf$/i.exec(baseName);
  if (legacyPrefixedMatch) {
    const candidate = `${legacyPrefixedMatch[1].toLowerCase()}/${legacyPrefixedMatch[2]}`;
    if (isValidArxivId(candidate)) {
      return candidate;
    }
  }

  const legacyBareMatch = /^(\d{7})(?:v\d+)?\.pdf$/i.exec(baseName);
  if (legacyBareMatch && rootDir) {
    const rel = path.relative(path.resolve(rootDir), path.resolve(filePath));
    const parts = rel.split(path.sep);
    // Matches <archive>/pdf/<yymm>/<7digits>.pdf or arxiv/<archive>/pdf/<yymm>/<7digits>.pdf
    const pdfIdx = parts.lastIndexOf('pdf');
    if (pdfIdx >= 1) {
      const archive = parts[pdfIdx - 1];
      const candidate = `${archive}/${legacyBareMatch[1]}`;
      if (isValidArxivId(candidate)) {
        return candidate;
      }
    }
  }

  return null;
}

export function listDownloadedArxivIds(
  localPdfDir: string | undefined,
): Set<string> {
  const ids = new Set<string>();
  for (const file of listDownloadedPdfFiles(localPdfDir)) {
    ids.add(file.id);
  }
  return ids;
}

export interface DownloadedPdfFile {
  id: string;
  version: string;
  filePath: string;
}

export function listDownloadedPdfFiles(
  localPdfDir: string | undefined,
): DownloadedPdfFile[] {
  const files: DownloadedPdfFile[] = [];
  if (!localPdfDir) return files;
  const resolvedRoot = path.resolve(localPdfDir);
  if (!existsSync(resolvedRoot)) return files;

  const walk = (dir: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        const parsedId = parseArxivIdFromPdfPath(fullPath, resolvedRoot);
        if (parsedId) {
          const verMatch = /(v\d+)\.pdf$/i.exec(entry.name);
          const version = verMatch ? verMatch[1].toLowerCase() : 'v1';
          files.push({ id: parsedId, version, filePath: fullPath });
        }
      }
    }
  };

  walk(resolvedRoot);
  return files;
}

export function findLocalPdfPath(
  rawId: string,
  localPdfDir: string | undefined,
  version?: string,
): string | null {
  if (!localPdfDir || !isValidArxivId(rawId)) {
    return null;
  }
  const parsed = parseArxivId(rawId);
  if (!parsed) return null;

  const resolvedRoot = path.resolve(localPdfDir);
  const ver = normalizeVersion(version) ?? parsed.version;
  const candidates: string[] = [];

  if (ver) {
    candidates.push(
      path.join(
        resolvedRoot,
        'arxiv',
        parsed.archive,
        'pdf',
        parsed.yymm,
        `${parsed.fileStem}${ver}.pdf`,
      ),
      path.join(resolvedRoot, parsed.archive, 'pdf', parsed.yymm, `${parsed.fileStem}${ver}.pdf`),
      path.join(resolvedRoot, `${parsed.fileStem}${ver}.pdf`),
    );
  } else {
    candidates.push(
      path.join(resolvedRoot, `${parsed.fileStem}.pdf`),
      path.join(
        resolvedRoot,
        'arxiv',
        parsed.archive,
        'pdf',
        parsed.yymm,
        `${parsed.fileStem}v1.pdf`,
      ),
    );
  }

  for (const candidate of candidates) {
    const resolvedCandidate = path.resolve(candidate);
    if (
      resolvedCandidate !== resolvedRoot &&
      !resolvedCandidate.startsWith(`${resolvedRoot}${path.sep}`)
    ) {
      continue;
    }
    if (existsSync(resolvedCandidate)) {
      return resolvedCandidate;
    }
  }
  return null;
}

function isPdfPayload(bytes: Uint8Array, contentType: string | null): boolean {
  const hasPdfHeader =
    bytes.length >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d; // -
  if (hasPdfHeader) return true;
  if (contentType && contentType.toLowerCase().includes('application/pdf') && bytes.length > 0) {
    return true;
  }
  return false;
}

export interface FetchPdfOptions extends ResolvePdfOptions {
  localPdfDir?: string;
  timeoutMs?: number;
}

export function getCanonicalLocalPdfPath(
  rawId: string,
  localPdfDir: string,
  version?: string,
): { absolutePath: string; relativePath: string; version: string } {
  const id = rawId.trim();
  if (!isValidArxivId(id)) {
    throw new InvalidArxivIdError(id);
  }
  const parsed = parseArxivId(id);
  if (!parsed) {
    throw new InvalidArxivIdError(id);
  }
  const resolvedVersion = normalizeVersion(version) ?? parsed.version ?? 'v1';
  const relativePath = path.posix.join(
    'arxiv',
    parsed.archive,
    'pdf',
    parsed.yymm,
    `${parsed.fileStem}${resolvedVersion}.pdf`,
  );
  const resolvedRoot = path.resolve(localPdfDir);
  const absolutePath = path.resolve(
    resolvedRoot,
    'arxiv',
    parsed.archive,
    'pdf',
    parsed.yymm,
    `${parsed.fileStem}${resolvedVersion}.pdf`,
  );
  if (
    absolutePath === resolvedRoot ||
    !absolutePath.startsWith(`${resolvedRoot}${path.sep}`)
  ) {
    throw new InvalidArxivIdError(id);
  }
  return { absolutePath, relativePath, version: resolvedVersion };
}

export function getLocalPdfStatus(
  rawId: string,
  localPdfDir: string,
  version?: string,
): LocalPdfStatus {
  const id = rawId.trim();
  if (!isValidArxivId(id)) {
    throw new InvalidArxivIdError(id);
  }
  const parsed = parseArxivId(id);
  if (!parsed) {
    throw new InvalidArxivIdError(id);
  }
  const resolvedVersion = normalizeVersion(version) ?? parsed.version ?? 'v1';
  const foundPath = findLocalPdfPath(id, localPdfDir, resolvedVersion);
  if (!foundPath) {
    return {
      id,
      version: resolvedVersion,
      downloaded: false,
      sizeBytes: null,
      relativePath: null,
    };
  }
  const stats = statSync(foundPath);
  const resolvedRoot = path.resolve(localPdfDir);
  const relativePath = path
    .relative(resolvedRoot, foundPath)
    .split(path.sep)
    .join('/');
  return {
    id,
    version: resolvedVersion,
    downloaded: true,
    sizeBytes: stats.size,
    relativePath,
    source: 'local',
  };
}

export async function readLocalPdfBuffer(
  rawId: string,
  localPdfDir: string,
  version?: string,
): Promise<PdfFetchResult | null> {
  const id = rawId.trim();
  if (!isValidArxivId(id)) {
    throw new InvalidArxivIdError(id);
  }
  const localPath = findLocalPdfPath(id, localPdfDir, version);
  if (!localPath) {
    return null;
  }
  const fileBuf = await readFile(localPath);
  return {
    buffer: new Uint8Array(fileBuf),
    source: 'local',
    upstreamUrl: localPath,
  };
}

export async function downloadAndSavePdf(
  rawId: string,
  options: FetchPdfOptions & { localPdfDir: string },
  fetchImpl: typeof fetch = fetch,
): Promise<LocalPdfStatus> {
  const id = rawId.trim();
  if (!isValidArxivId(id)) {
    throw new InvalidArxivIdError(id);
  }
  const existing = getLocalPdfStatus(id, options.localPdfDir, options.version);
  if (existing.downloaded) {
    return { ...existing, source: 'local' };
  }

  const target = getCanonicalLocalPdfPath(
    id,
    options.localPdfDir,
    options.version,
  );
  const result = await fetchPdfBuffer(
    id,
    {
      source: options.source,
      version: target.version,
      timeoutMs: options.timeoutMs,
      localPdfDir: undefined,
    },
    fetchImpl,
  );

  await mkdir(path.dirname(target.absolutePath), { recursive: true });
  const tmpPath = `${target.absolutePath}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmpPath, result.buffer);
  await rename(tmpPath, target.absolutePath);

  return {
    id,
    version: target.version,
    downloaded: true,
    sizeBytes: result.buffer.byteLength,
    relativePath: target.relativePath,
    source: result.source,
  };
}

export async function fetchPdfBuffer(
  rawId: string,
  options: FetchPdfOptions = {},
  fetchImpl: typeof fetch = fetch,
): Promise<PdfFetchResult> {
  const id = rawId.trim();
  if (!isValidArxivId(id)) {
    throw new InvalidArxivIdError(id);
  }

  const localPath = findLocalPdfPath(id, options.localPdfDir, options.version);
  if (localPath) {
    const fileBuf = await readFile(localPath);
    return {
      buffer: new Uint8Array(fileBuf),
      source: 'local',
      upstreamUrl: localPath,
    };
  }

  const candidates = resolveUpstreamPdfUrls(id, options);
  const timeoutMs = options.timeoutMs ?? 20_000;
  const errors: string[] = [];

  for (const candidate of candidates) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(candidate.url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'arxiv-client/0.1 (local metadata browser)',
          Accept: 'application/pdf,*/*',
        },
        redirect: 'follow',
      });
      if (!response.ok) {
        errors.push(`${candidate.source}: HTTP ${response.status}`);
        continue;
      }
      const arrayBuf = await response.arrayBuffer();
      const bytes = new Uint8Array(arrayBuf);
      if (!isPdfPayload(bytes, response.headers.get('content-type'))) {
        errors.push(`${candidate.source}: response was not a valid PDF`);
        continue;
      }
      return {
        buffer: bytes,
        source: candidate.source,
        upstreamUrl: candidate.url,
      };
    } catch (err) {
      errors.push(
        `${candidate.source}: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error(`Unable to fetch PDF for ${id} (${errors.join('; ')})`);
}
