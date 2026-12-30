import { createReadStream, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import type {
  ArxivPaper,
  PaginatedPapersResponse,
  PaperQuery,
  PaperSortOrder,
} from './types.ts';
import { normalizeYearMonthFilter, parseArxivId } from './gcs-utils.ts';

export interface ByteSpan {
  byteOffset: number;
  byteLength: number;
}

const SMALL_FILE_THRESHOLD_BYTES = 4 * 1024 * 1024;
const MODERN_ID_PREFIX_RE = /^\d{4}\.\d+/;

export function getPaperPublishedAt(paper: ArxivPaper): string {
  const firstCreated = paper.versions?.[0]?.created;
  if (firstCreated) {
    const parsedMs = Date.parse(firstCreated);
    if (!Number.isNaN(parsedMs)) {
      return new Date(parsedMs).toISOString();
    }
  }
  if (paper.update_date && paper.update_date.length >= 10) {
    return `${paper.update_date.slice(0, 10)}T00:00:00.000Z`;
  }
  return '';
}

function comparePapers(a: ArxivPaper, b: ArxivPaper, sort: PaperSortOrder): number {
  if (sort === 'id_asc') {
    return a.id.localeCompare(b.id);
  }
  if (sort === 'id_desc') {
    return b.id.localeCompare(a.id);
  }
  const pa = getPaperPublishedAt(a);
  const pb = getPaperPublishedAt(b);
  if (sort === 'oldest') {
    if (pa !== pb) return pa.localeCompare(pb);
    return a.id.localeCompare(b.id);
  }
  // 'newest' (and fallback for 'relevance' during streaming mode)
  if (pa !== pb) return pb.localeCompare(pa);
  return b.id.localeCompare(a.id);
}

export async function readPaperAtOffset(
  filePath: string,
  byteOffset: number,
  byteLength: number,
): Promise<ArxivPaper> {
  const handle = await open(filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(byteLength);
    const { bytesRead } = await handle.read(buffer, 0, byteLength, byteOffset);
    const text = buffer.subarray(0, bytesRead).toString('utf8').trim();
    return JSON.parse(text) as ArxivPaper;
  } finally {
    await handle.close();
  }
}

export async function readPapersAtOffsets(
  filePath: string,
  spans: ReadonlyArray<ByteSpan>,
): Promise<ArxivPaper[]> {
  if (spans.length === 0) {
    return [];
  }
  const handle = await open(filePath, 'r');
  try {
    const results: ArxivPaper[] = [];
    for (const span of spans) {
      const buffer = Buffer.allocUnsafe(span.byteLength);
      const { bytesRead } = await handle.read(
        buffer,
        0,
        span.byteLength,
        span.byteOffset,
      );
      const text = buffer.subarray(0, bytesRead).toString('utf8').trim();
      if (text) {
        results.push(JSON.parse(text) as ArxivPaper);
      }
    }
    return results;
  } finally {
    await handle.close();
  }
}

function getPaperYymm(paper: ArxivPaper): string {
  const parsed = parseArxivId(paper.id);
  if (parsed) {
    return parsed.yymm;
  }
  if (paper.update_date && paper.update_date.length >= 7) {
    return `${paper.update_date.slice(2, 4)}${paper.update_date.slice(5, 7)}`;
  }
  return '';
}

function getPaperYearMonth(paper: ArxivPaper): string {
  const firstCreated = paper.versions?.[0]?.created;
  if (firstCreated) {
    const parsedMs = Date.parse(firstCreated);
    if (!Number.isNaN(parsedMs)) {
      const d = new Date(parsedMs);
      const month = String(d.getUTCMonth() + 1).padStart(2, '0');
      return `${d.getUTCFullYear()}-${month}`;
    }
  }
  if (paper.update_date && paper.update_date.length >= 7) {
    return paper.update_date.slice(0, 7);
  }
  const parsed = parseArxivId(paper.id);
  if (parsed) {
    const yy = Number(parsed.yymm.slice(0, 2));
    const yyyy = yy >= 90 ? `19${parsed.yymm.slice(0, 2)}` : `20${parsed.yymm.slice(0, 2)}`;
    return `${yyyy}-${parsed.yymm.slice(2, 4)}`;
  }
  return '';
}

export function matchesPaperQuery(paper: ArxivPaper, query: PaperQuery): boolean {
  if (Array.isArray(query.ids) && !query.ids.includes(paper.id)) {
    return false;
  }
  if (Array.isArray(query.excludeIds) && query.excludeIds.includes(paper.id)) {
    return false;
  }

  const includeCats = Array.from(
    new Set([
      ...(query.categories ?? []),
      ...(query.category?.trim() ? [query.category.trim()] : []),
    ]),
  ).filter(Boolean);
  const excludeCats = (query.excludeCategories ?? []).filter(Boolean);

  if (includeCats.length > 0 || excludeCats.length > 0) {
    const cats = paper.categories ? paper.categories.split(/\s+/) : [];
    if (includeCats.length > 0 && !includeCats.some((c) => cats.includes(c))) {
      return false;
    }
    if (excludeCats.length > 0 && excludeCats.some((c) => cats.includes(c))) {
      return false;
    }
  }

  if (query.hasDoi && !paper.doi?.trim()) {
    return false;
  }
  if (query.noDoi && paper.doi?.trim()) {
    return false;
  }

  if (query.hasJournal && !paper['journal-ref']?.trim()) {
    return false;
  }
  if (query.noJournal && paper['journal-ref']?.trim()) {
    return false;
  }

  if (query.yearMonth) {
    const norm = normalizeYearMonthFilter(query.yearMonth);
    if (norm.yearMonth || norm.yymm) {
      const paperYm = getPaperYearMonth(paper);
      const paperYymm = getPaperYymm(paper);
      if (paperYm !== norm.yearMonth && paperYymm !== norm.yymm) {
        return false;
      }
    }
  }

  if (query.publishedAfter?.trim() || query.publishedBefore?.trim()) {
    const pubAt = getPaperPublishedAt(paper);
    if (query.publishedAfter?.trim()) {
      const afterBound =
        query.publishedAfter.trim().length === 10
          ? `${query.publishedAfter.trim()}T00:00:00.000Z`
          : query.publishedAfter.trim();
      if (!pubAt || pubAt < afterBound) {
        return false;
      }
    }
    if (query.publishedBefore?.trim()) {
      const beforeBound =
        query.publishedBefore.trim().length === 10
          ? `${query.publishedBefore.trim()}T23:59:59.999Z`
          : query.publishedBefore.trim();
      if (!pubAt || pubAt > beforeBound) {
        return false;
      }
    }
  }

  if (query.author?.trim()) {
    const authorHaystack = paper.authors.toLowerCase();
    const authorTokens = query.author.trim().toLowerCase().split(/\s+/).filter(Boolean);
    for (const token of authorTokens) {
      if (!authorHaystack.includes(token)) {
        return false;
      }
    }
  }

  if (query.title?.trim()) {
    const titleHaystack = paper.title.toLowerCase();
    const titleTokens = query.title.trim().toLowerCase().split(/\s+/).filter(Boolean);
    for (const token of titleTokens) {
      if (!titleHaystack.includes(token)) {
        return false;
      }
    }
  }

  const rawQ = query.q?.trim().toLowerCase();
  if (rawQ) {
    const tokens = rawQ.split(/\s+/).filter(Boolean);
    const field = query.field ?? 'all';
    let haystack = '';
    if (field === 'id') {
      haystack = paper.id.toLowerCase();
    } else if (field === 'title') {
      haystack = paper.title.toLowerCase();
    } else if (field === 'authors') {
      haystack = paper.authors.toLowerCase();
    } else if (field === 'abstract') {
      haystack = paper.abstract.toLowerCase();
    } else {
      haystack = `${paper.id} ${paper.title} ${paper.authors} ${paper.abstract} ${paper.categories}`.toLowerCase();
    }
    for (const token of tokens) {
      if (!haystack.includes(token)) {
        return false;
      }
    }
  }

  return true;
}

async function sampleIdAtOffset(
  handle: Awaited<ReturnType<typeof open>>,
  offset: number,
  fileSize: number,
): Promise<string | null> {
  const probeSize = Math.min(32 * 1024, Math.max(0, fileSize - offset));
  if (probeSize === 0) return null;
  const buf = Buffer.allocUnsafe(probeSize);
  const { bytesRead } = await handle.read(buf, 0, probeSize, offset);
  const slice = buf.subarray(0, bytesRead);

  let lineStart = offset === 0 ? 0 : slice.indexOf(0x0a) + 1;
  if (offset !== 0 && lineStart === 0) return null;

  while (lineStart < slice.length) {
    const lineEnd = slice.indexOf(0x0a, lineStart);
    const rawLine =
      lineEnd === -1
        ? slice.subarray(lineStart)
        : slice.subarray(lineStart, lineEnd);
    const text = rawLine.toString('utf8').trim();
    if (text) {
      const m = /"id"\s*:\s*"([^"]+)"/.exec(text);
      if (m) return m[1];
    }
    if (lineEnd === -1) break;
    lineStart = lineEnd + 1;
  }
  return null;
}

/**
 * In the arXiv OAI snapshot, modern numeric IDs (`YYMM.NNNNN`, ordered
 * chronologically up to the latest publication) appear first, followed by
 * legacy alphabetic archive IDs (`acc-phys/...`, `astro-ph/...`, ...).
 * Binary search finds the byte offset of that boundary in O(log N) reads.
 */
async function findModernSectionEndOffset(
  filePath: string,
  fileSize: number,
): Promise<number> {
  const handle = await open(filePath, 'r');
  try {
    const firstId = await sampleIdAtOffset(handle, 0, fileSize);
    if (!firstId || !MODERN_ID_PREFIX_RE.test(firstId)) {
      return fileSize;
    }

    const tailProbeStart = Math.max(0, fileSize - 32 * 1024);
    const tailId = await sampleIdAtOffset(handle, tailProbeStart, fileSize);
    if (tailId && MODERN_ID_PREFIX_RE.test(tailId)) {
      return fileSize;
    }

    let low = 0;
    let high = fileSize;
    while (high - low > 16 * 1024) {
      const mid = Math.floor((low + high) / 2);
      const id = await sampleIdAtOffset(handle, mid, fileSize);
      if (id && MODERN_ID_PREFIX_RE.test(id)) {
        low = mid;
      } else {
        high = mid;
      }
    }

    // Refine within the final ~32 KB window to find the exact byte after the last modern line
    const windowStart = Math.max(0, low - 4096);
    const windowSize = Math.min(fileSize - windowStart, high - windowStart + 32 * 1024);
    const buf = Buffer.allocUnsafe(windowSize);
    const { bytesRead } = await handle.read(buf, 0, windowSize, windowStart);
    const slice = buf.subarray(0, bytesRead);

    let pos = windowStart === 0 ? 0 : slice.indexOf(0x0a) + 1;
    let lastModernEnd = low;
    while (pos < slice.length) {
      const nl = slice.indexOf(0x0a, pos);
      if (nl === -1) break;
      const lineText = slice.subarray(pos, nl).toString('utf8').trim();
      const m = /"id"\s*:\s*"([^"]+)"/.exec(lineText);
      if (m) {
        if (MODERN_ID_PREFIX_RE.test(m[1])) {
          lastModernEnd = windowStart + nl + 1;
        } else {
          break;
        }
      }
      pos = nl + 1;
    }
    return lastModernEnd;
  } finally {
    await handle.close();
  }
}

async function scanJsonlBackwards(
  filePath: string,
  endOffset: number,
  query: PaperQuery,
  options: {
    hasFilter: boolean;
    skip: number;
    pageSize: number;
    targetMatches: number;
    maxScanRecords: number;
    maxScanMs: number;
    startTime: number;
  },
): Promise<{
  items: ArxivPaper[];
  matchedCount: number;
  partial: boolean;
}> {
  const chunkSize = 512 * 1024;
  const handle = await open(filePath, 'r');
  const items: ArxivPaper[] = [];
  let matchedCount = 0;
  let scannedCount = 0;
  let partial = false;
  let cursor = endOffset;
  let carry = Buffer.alloc(0);

  const processLine = (lineBuf: Buffer): boolean => {
    let end = lineBuf.length;
    if (end > 0 && lineBuf[end - 1] === 0x0d) {
      end -= 1;
    }
    if (end === 0) return false;

    scannedCount += 1;
    if (!options.hasFilter && matchedCount < options.skip) {
      matchedCount += 1;
      return false;
    }

    let paper: ArxivPaper;
    try {
      paper = JSON.parse(lineBuf.subarray(0, end).toString('utf8')) as ArxivPaper;
    } catch {
      return false;
    }

    if (!options.hasFilter || matchesPaperQuery(paper, query)) {
      if (matchedCount >= options.skip && items.length < options.pageSize) {
        items.push(paper);
      }
      matchedCount += 1;
      if (matchedCount >= options.targetMatches) {
        return true;
      }
    }

    if (
      scannedCount >= options.maxScanRecords ||
      Date.now() - options.startTime >= options.maxScanMs
    ) {
      partial = true;
      return true;
    }
    return false;
  };

  try {
    while (cursor > 0) {
      const readLen = Math.min(chunkSize, cursor);
      const readPos = cursor - readLen;
      const buf = Buffer.allocUnsafe(readLen);
      const { bytesRead } = await handle.read(buf, 0, readLen, readPos);
      const chunk = buf.subarray(0, bytesRead);
      const combined = carry.length > 0 ? Buffer.concat([chunk, carry]) : chunk;

      let lineEnd = combined.length;
      if (lineEnd > 0 && combined[lineEnd - 1] === 0x0a) {
        lineEnd -= 1;
      }

      let done = false;
      while (lineEnd > 0) {
        const prevNl = combined.lastIndexOf(0x0a, lineEnd - 1);
        if (prevNl === -1) {
          // Incomplete line extending into earlier chunk
          carry = Buffer.from(combined.subarray(0, lineEnd));
          break;
        }
        const lineBuf = combined.subarray(prevNl + 1, lineEnd);
        if (processLine(lineBuf)) {
          done = true;
          break;
        }
        lineEnd = prevNl;
        if (lineEnd === 0) {
          carry = Buffer.alloc(0);
        }
      }

      if (done) {
        break;
      }
      if (readPos === 0 && carry.length > 0) {
        processLine(carry);
        carry = Buffer.alloc(0);
      }
      cursor = readPos;
    }
  } finally {
    await handle.close();
  }

  return { items, matchedCount, partial };
}

async function binarySearchSectionById(
  handle: Awaited<ReturnType<typeof open>>,
  startOffset: number,
  endOffset: number,
  targetId: string,
  fileSize: number,
): Promise<ArxivPaper | null> {
  let low = startOffset;
  let high = endOffset;

  while (high - low > 32 * 1024) {
    const mid = Math.floor((low + high) / 2);
    const sampledId = await sampleIdAtOffset(handle, mid, fileSize);
    if (!sampledId) {
      break;
    }
    if (sampledId === targetId) {
      break;
    }
    if (sampledId < targetId) {
      low = mid;
    } else {
      high = mid;
    }
  }

  const windowStart = Math.max(startOffset, low - 4096);
  const windowEnd = Math.min(endOffset, high + 32 * 1024);
  const windowSize = Math.max(0, windowEnd - windowStart);
  if (windowSize === 0) return null;

  const buf = Buffer.allocUnsafe(windowSize);
  const { bytesRead } = await handle.read(buf, 0, windowSize, windowStart);
  const slice = buf.subarray(0, bytesRead);

  let pos = windowStart === 0 ? 0 : slice.indexOf(0x0a) + 1;
  if (windowStart !== 0 && pos === 0) return null;

  const needle = Buffer.from(`"id":"${targetId}"`, 'utf8');
  const needleSpaced = Buffer.from(`"id": "${targetId}"`, 'utf8');

  while (pos < slice.length) {
    const nl = slice.indexOf(0x0a, pos);
    const lineBuf = nl === -1 ? slice.subarray(pos) : slice.subarray(pos, nl);
    if (lineBuf.length > 0 && (lineBuf.includes(needle) || lineBuf.includes(needleSpaced))) {
      try {
        const parsed = JSON.parse(lineBuf.toString('utf8').trim()) as ArxivPaper;
        if (parsed.id === targetId) {
          return parsed;
        }
      } catch {
        // ignore malformed lines
      }
    }
    if (nl === -1) break;
    pos = nl + 1;
  }

  return null;
}

async function lookupPapersByIdsInLargeJsonl(
  filePath: string,
  fileSize: number,
  ids: ReadonlyArray<string>,
): Promise<ArxivPaper[]> {
  const uniqueIds = Array.from(new Set(ids));
  if (uniqueIds.length === 0) return [];

  const modernEnd = await findModernSectionEndOffset(filePath, fileSize);
  const handle = await open(filePath, 'r');
  const found: ArxivPaper[] = [];

  try {
    for (const id of uniqueIds) {
      const isModern = MODERN_ID_PREFIX_RE.test(id);
      const paper = isModern
        ? await binarySearchSectionById(handle, 0, modernEnd, id, fileSize)
        : await binarySearchSectionById(handle, modernEnd, fileSize, id, fileSize);
      if (paper) {
        found.push(paper);
      }
    }
  } finally {
    await handle.close();
  }

  return found;
}

export interface ScanJsonlOptions {
  maxScanRecords?: number;
  maxScanMs?: number;
  mode?: 'streaming' | 'indexing';
}

export async function scanJsonlPapers(
  filePath: string,
  query: PaperQuery,
  options: ScanJsonlOptions = {},
): Promise<PaginatedPapersResponse> {
  const start = Date.now();
  const page = Math.max(1, Math.floor(query.page ?? 1));
  const pageSize = Math.min(100, Math.max(1, Math.floor(query.pageSize ?? 20)));
  const skip =
    typeof query.offset === 'number' && Number.isFinite(query.offset) && query.offset >= 0
      ? Math.floor(query.offset)
      : (page - 1) * pageSize;
  const targetMatches = skip + pageSize + 1;
  const sort: PaperSortOrder = query.sort ?? 'newest';

  const hasFilter = Boolean(
    query.q?.trim() ||
      query.author?.trim() ||
      query.title?.trim() ||
      query.category?.trim() ||
      (query.categories && query.categories.length > 0) ||
      (query.excludeCategories && query.excludeCategories.length > 0) ||
      query.yearMonth?.trim() ||
      query.publishedAfter?.trim() ||
      query.publishedBefore?.trim() ||
      query.hasDoi ||
      query.noDoi ||
      query.hasJournal ||
      query.noJournal ||
      Array.isArray(query.ids) ||
      (Array.isArray(query.excludeIds) && query.excludeIds.length > 0),
  );

  if (Array.isArray(query.ids) && query.ids.length === 0) {
    return {
      items: [],
      page,
      pageSize,
      total: 0,
      hasMore: false,
      mode: options.mode ?? 'streaming',
      partial: false,
      queryTimeMs: Date.now() - start,
    };
  }

  const fileSize = statSync(filePath).size;

  // Large files with an explicit bounded ID list (e.g. "Downloaded" filter):
  // O(log N) lookup per ID so results are exact, instant, and sorted properly.
  if (
    fileSize > SMALL_FILE_THRESHOLD_BYTES &&
    Array.isArray(query.ids) &&
    query.ids.length <= 500
  ) {
    const candidates = await lookupPapersByIdsInLargeJsonl(
      filePath,
      fileSize,
      query.ids,
    );
    const matches = candidates.filter((paper) => matchesPaperQuery(paper, query));
    matches.sort((a, b) => comparePapers(a, b, sort));
    const items = matches.slice(skip, skip + pageSize);
    return {
      items,
      page,
      pageSize,
      total: matches.length,
      hasMore: skip + items.length < matches.length,
      mode: options.mode ?? 'streaming',
      partial: false,
      queryTimeMs: Date.now() - start,
    };
  }

  // Small files: sort accurately in memory for deterministic results
  if (fileSize <= SMALL_FILE_THRESHOLD_BYTES) {
    const matches: ArxivPaper[] = [];
    const stream = createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    let leftover = Buffer.alloc(0);

    const handleLine = (lineBuf: Buffer) => {
      let end = lineBuf.length;
      if (end > 0 && lineBuf[end - 1] === 0x0d) end -= 1;
      if (end === 0) return;
      try {
        const paper = JSON.parse(lineBuf.subarray(0, end).toString('utf8')) as ArxivPaper;
        if (!hasFilter || matchesPaperQuery(paper, query)) {
          matches.push(paper);
        }
      } catch {
        // ignore malformed lines
      }
    };

    try {
      for await (const rawChunk of stream) {
        const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
        let searchStart = 0;
        let newlineIdx = chunk.indexOf(0x0a, searchStart);
        while (newlineIdx !== -1) {
          const piece = chunk.subarray(searchStart, newlineIdx);
          const lineBuf = leftover.length > 0 ? Buffer.concat([leftover, piece]) : piece;
          leftover = Buffer.alloc(0);
          handleLine(lineBuf);
          searchStart = newlineIdx + 1;
          newlineIdx = chunk.indexOf(0x0a, searchStart);
        }
        if (searchStart < chunk.length) {
          const tail = chunk.subarray(searchStart);
          leftover = leftover.length > 0 ? Buffer.concat([leftover, tail]) : Buffer.from(tail);
        }
      }
      if (leftover.length > 0) {
        handleLine(leftover);
      }
    } finally {
      if (!stream.destroyed) {
        stream.destroy();
      }
    }

    matches.sort((a, b) => comparePapers(a, b, sort));
    const items = matches.slice(skip, skip + pageSize);
    return {
      items,
      page,
      pageSize,
      total: matches.length,
      hasMore: skip + items.length < matches.length,
      mode: options.mode ?? 'streaming',
      partial: false,
      queryTimeMs: Date.now() - start,
    };
  }

  const maxScanRecords = options.maxScanRecords ?? (hasFilter ? 200_000 : Number.POSITIVE_INFINITY);
  const maxScanMs = options.maxScanMs ?? (hasFilter ? 2500 : Number.POSITIVE_INFINITY);

  // Large snapshot files: scan backwards from the end of the modern ID section for latest-first browsing
  if (sort === 'newest' || sort === 'id_desc') {
    const modernEnd = await findModernSectionEndOffset(filePath, fileSize);
    const { items, matchedCount, partial } = await scanJsonlBackwards(
      filePath,
      modernEnd,
      query,
      {
        hasFilter,
        skip,
        pageSize,
        targetMatches,
        maxScanRecords,
        maxScanMs,
        startTime: start,
      },
    );
    const hasMore = matchedCount > skip + pageSize;
    return {
      items,
      page,
      pageSize,
      total: partial || hasMore ? null : matchedCount,
      hasMore,
      mode: options.mode ?? 'streaming',
      partial,
      queryTimeMs: Date.now() - start,
    };
  }

  const items: ArxivPaper[] = [];
  let matchedCount = 0;
  let scannedCount = 0;
  let partial = false;
  let stoppedEarly = false;

  const stream = createReadStream(filePath, { highWaterMark: 1024 * 1024 });
  let leftover = Buffer.alloc(0);

  const processLine = (lineBuf: Buffer): boolean => {
    if (lineBuf.length === 0) {
      return false;
    }
    let end = lineBuf.length;
    if (lineBuf[end - 1] === 0x0d) {
      end -= 1;
    }
    if (end === 0) {
      return false;
    }
    scannedCount += 1;

    const lineText = lineBuf.subarray(0, end).toString('utf8');
    if (!hasFilter && matchedCount < skip) {
      matchedCount += 1;
      return false;
    }

    let paper: ArxivPaper;
    try {
      paper = JSON.parse(lineText) as ArxivPaper;
    } catch {
      return false;
    }

    if (!hasFilter || matchesPaperQuery(paper, query)) {
      if (matchedCount >= skip && items.length < pageSize) {
        items.push(paper);
      }
      matchedCount += 1;
      if (matchedCount >= targetMatches) {
        stoppedEarly = true;
        return true;
      }
    }

    if (scannedCount >= maxScanRecords || Date.now() - start >= maxScanMs) {
      partial = true;
      stoppedEarly = true;
      return true;
    }
    return false;
  };

  try {
    for await (const rawChunk of stream) {
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      let searchStart = 0;
      let newlineIdx = chunk.indexOf(0x0a, searchStart);

      while (newlineIdx !== -1) {
        const piece = chunk.subarray(searchStart, newlineIdx);
        const lineBuf = leftover.length > 0 ? Buffer.concat([leftover, piece]) : piece;
        leftover = Buffer.alloc(0);

        if (processLine(lineBuf)) {
          stream.destroy();
          break;
        }
        searchStart = newlineIdx + 1;
        newlineIdx = chunk.indexOf(0x0a, searchStart);
      }

      if (stoppedEarly) {
        break;
      }
      if (searchStart < chunk.length) {
        const tail = chunk.subarray(searchStart);
        leftover = leftover.length > 0 ? Buffer.concat([leftover, tail]) : Buffer.from(tail);
      }
    }

    if (!stoppedEarly && leftover.length > 0) {
      processLine(leftover);
    }
  } finally {
    if (!stream.destroyed) {
      stream.destroy();
    }
  }

  const hasMore = matchedCount > skip + pageSize;
  const total = hasFilter || partial || hasMore ? (partial || hasMore ? null : matchedCount) : matchedCount;

  return {
    items,
    page,
    pageSize,
    total,
    hasMore,
    mode: options.mode ?? 'streaming',
    partial,
    queryTimeMs: Date.now() - start,
  };
}

export async function findPaperByIdInJsonl(
  filePath: string,
  targetId: string,
  options: { maxScanMs?: number } = {},
): Promise<ArxivPaper | null> {
  const cleanId = targetId.trim();
  if (!cleanId) {
    return null;
  }
  const needle = Buffer.from(`"id":"${cleanId}"`, 'utf8');
  const needleSpaced = Buffer.from(`"id": "${cleanId}"`, 'utf8');
  const maxScanMs = options.maxScanMs ?? 5000;
  const start = Date.now();

  const stream = createReadStream(filePath, { highWaterMark: 1024 * 1024 });
  let leftover = Buffer.alloc(0);

  const checkLine = (lineBuf: Buffer): ArxivPaper | null => {
    if (lineBuf.length === 0) return null;
    if (!lineBuf.includes(needle) && !lineBuf.includes(needleSpaced)) {
      return null;
    }
    try {
      const parsed = JSON.parse(lineBuf.toString('utf8').trim()) as ArxivPaper;
      return parsed.id === cleanId ? parsed : null;
    } catch {
      return null;
    }
  };

  try {
    for await (const rawChunk of stream) {
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      let searchStart = 0;
      let newlineIdx = chunk.indexOf(0x0a, searchStart);

      while (newlineIdx !== -1) {
        const piece = chunk.subarray(searchStart, newlineIdx);
        const lineBuf = leftover.length > 0 ? Buffer.concat([leftover, piece]) : piece;
        leftover = Buffer.alloc(0);

        const found = checkLine(lineBuf);
        if (found) {
          stream.destroy();
          return found;
        }
        if (Date.now() - start >= maxScanMs) {
          stream.destroy();
          return null;
        }
        searchStart = newlineIdx + 1;
        newlineIdx = chunk.indexOf(0x0a, searchStart);
      }

      if (searchStart < chunk.length) {
        const tail = chunk.subarray(searchStart);
        leftover = leftover.length > 0 ? Buffer.concat([leftover, tail]) : Buffer.from(tail);
      }
    }

    if (leftover.length > 0) {
      return checkLine(leftover);
    }
    return null;
  } finally {
    if (!stream.destroyed) {
      stream.destroy();
    }
  }
}
