import { createHash } from 'node:crypto';

export interface TextChunk {
  text: string;
  contentKey: string;
  charStart: number;
  charEnd: number;
  tokenEst: number;
  ordinal: number;
}

export interface ChunkerOptions {
  minChars?: number;
  targetChars?: number;
  maxChars?: number;
}

export function toCanonicalId(catalogueId: string, itemId: string): string {
  return `${catalogueId}:${itemId}`;
}

export function normalizePageText(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const KNOWN_SECTION_HEADINGS = new Set([
  'abstract',
  'introduction',
  'background',
  'related work',
  'methodology',
  'methods',
  'method',
  'experiments',
  'experimental setup',
  'results',
  'discussion',
  'conclusion',
  'conclusions',
  'acknowledgments',
  'acknowledgements',
  'appendix',
  'references',
  'bibliography',
]);

function isHeadingLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 90) return false;
  if (/[.,;]$/.test(trimmed)) return false;
  if (trimmed.startsWith('$') || trimmed.startsWith('-') || trimmed.startsWith('*')) {
    return false;
  }

  const lower = trimmed.toLowerCase();
  if (KNOWN_SECTION_HEADINGS.has(lower)) {
    return true;
  }
  // Numbered headings like "1 Introduction", "2.1 Methods", "A. Proof Details"
  if (/^(?:\d+(?:\.\d+)*|[A-Z])\s+[A-Z][^\n]{1,75}$/.test(trimmed)) {
    return true;
  }
  if (/^(?:\d+(?:\.\d+)*|[A-Z])\.\s+[A-Z][^\n]{1,75}$/.test(trimmed)) {
    return true;
  }
  // Short ALL-CAPS standalone heading
  if (
    trimmed.length >= 4 &&
    trimmed.length <= 50 &&
    /^[A-Z][A-Z0-9\s:&-]+$/.test(trimmed) &&
    /[A-Z]{3,}/.test(trimmed)
  ) {
    return true;
  }
  return false;
}

/**
 * Formats extracted PDF page text into clean, readable Markdown while
 * preserving paragraphs, lists, headings, and inline/display math tokens.
 */
export function formatPageTextAsMarkdown(raw: string): string {
  const normalized = normalizePageText(raw);
  if (!normalized) return '';

  // Rejoin simple hyphenated line wraps ("resumma-\ntion" -> "resummation")
  const dehyphenated = normalized.replace(
    /([A-Za-z]{2,})-\n([a-z]{2,})/g,
    '$1$2',
  );

  const lines = dehyphenated.split('\n');
  const blocks: string[] = [];
  let paragraphLines: string[] = [];

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    blocks.push(paragraphLines.join(' ').replace(/\s{2,}/g, ' ').trim());
    paragraphLines = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushParagraph();
      continue;
    }

    if (/^[•▪◦‣]\s*/.test(line)) {
      flushParagraph();
      blocks.push(`- ${line.replace(/^[•▪◦‣]\s*/, '').trim()}`);
      continue;
    }

    if (/^[-*]\s+/.test(line)) {
      flushParagraph();
      blocks.push(`- ${line.replace(/^[-*]\s+/, '').trim()}`);
      continue;
    }

    if (/^\d+\)\s+/.test(line)) {
      flushParagraph();
      blocks.push(line.replace(/^(\d+)\)\s+/, '$1. '));
      continue;
    }

    if (isHeadingLine(line)) {
      flushParagraph();
      blocks.push(`### ${line}`);
      continue;
    }

    paragraphLines.push(line);
  }
  flushParagraph();

  // Keep consecutive list items grouped with single newlines
  const out: string[] = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const cur = blocks[i];
    const prev = out[out.length - 1];
    const isListItem = cur.startsWith('- ') || /^\d+\.\s+/.test(cur);
    const prevIsListItem =
      typeof prev === 'string' &&
      (prev.startsWith('- ') || /^\d+\.\s+/.test(prev));
    if (isListItem && prevIsListItem) {
      out[out.length - 1] = `${prev}\n${cur}`;
    } else {
      out.push(cur);
    }
  }

  return out.join('\n\n').trim();
}

export function computeContentKey(text: string): string {
  return createHash('sha256').update(text.trim(), 'utf8').digest('hex');
}

// Deterministic 256-entry Gear hash table seeded with a fixed SplitMix32 seed
function buildGearTable(): Uint32Array {
  const table = new Uint32Array(256);
  let state = 0x9e3779b9 >>> 0;
  for (let i = 0; i < 256; i += 1) {
    state = (state + 0x9e3779b9) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    table[i] = (z ^ (z >>> 16)) >>> 0;
  }
  return table;
}

const GEAR_TABLE = buildGearTable();
const MASK_STRICT = 0x000003ff; // ~1/1024 chance before target
const MASK_LOOSE = 0x000000ff; // ~1/256 chance after target

function isHighSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xd800 && codeUnit <= 0xdbff;
}

function isLowSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xdc00 && codeUnit <= 0xdfff;
}

function avoidSurrogateSplit(text: string, index: number): number {
  if (index <= 0 || index >= text.length) return index;
  const prev = text.charCodeAt(index - 1);
  const curr = text.charCodeAt(index);
  if (isHighSurrogate(prev) && isLowSurrogate(curr)) {
    return index + 1 <= text.length ? index + 1 : index - 1;
  }
  return index;
}

function snapCutPoint(
  text: string,
  start: number,
  rawCut: number,
  maxEnd: number,
  minEnd: number,
): number {
  const windowRadius = 120;
  const searchStart = Math.max(start + minEnd, rawCut - windowRadius);
  const searchEnd = Math.min(maxEnd, rawCut + windowRadius);
  if (searchEnd <= searchStart) {
    return avoidSurrogateSplit(text, rawCut);
  }

  const windowSlice = text.slice(searchStart, searchEnd);
  const pickNearest = (matches: number[]): number | null => {
    if (matches.length === 0) return null;
    let best = matches[0];
    let bestDist = Math.abs(best - rawCut);
    for (let i = 1; i < matches.length; i += 1) {
      const d = Math.abs(matches[i] - rawCut);
      if (d < bestDist) {
        best = matches[i];
        bestDist = d;
      }
    }
    return avoidSurrogateSplit(text, best);
  };

  const findAll = (pattern: RegExp, offsetAfter: (m: RegExpExecArray) => number): number[] => {
    const indices: number[] = [];
    let m: RegExpExecArray | null;
    while ((m = pattern.exec(windowSlice)) !== null) {
      const absIdx = searchStart + offsetAfter(m);
      if (absIdx > start && absIdx <= maxEnd) {
        indices.push(absIdx);
      }
    }
    return indices;
  };

  const paraBreak = pickNearest(findAll(/\n\n/g, (m) => m.index + 2));
  if (paraBreak !== null) return paraBreak;

  const lineBreak = pickNearest(findAll(/\n/g, (m) => m.index + 1));
  if (lineBreak !== null) return lineBreak;

  const sentBreak = pickNearest(findAll(/\.\s+/g, (m) => m.index + m[0].length));
  if (sentBreak !== null) return sentBreak;

  const wsBreak = pickNearest(findAll(/\s+/g, (m) => m.index + m[0].length));
  if (wsBreak !== null) return wsBreak;

  return avoidSurrogateSplit(text, rawCut);
}

/**
 * Splits normalized page text into deterministic content-defined chunks
 * (FastCDC with Unicode character-count gates and line/paragraph snapping).
 */
export function chunkPageText(
  rawText: string,
  options: ChunkerOptions = {},
): TextChunk[] {
  const text = normalizePageText(rawText);
  if (!text) return [];

  const minChars = Math.max(100, Math.floor(options.minChars ?? 600));
  const targetChars = Math.max(minChars, Math.floor(options.targetChars ?? 1200));
  const maxChars = Math.max(targetChars, Math.floor(options.maxChars ?? 2000));

  const chunks: TextChunk[] = [];
  let cursor = 0;
  let ordinal = 0;

  while (cursor < text.length) {
    const remaining = text.length - cursor;
    let cut = text.length;

    if (remaining > maxChars) {
      const maxEnd = avoidSurrogateSplit(text, cursor + maxChars);
      let fp = 0;
      let chosen: number | null = null;
      let pos = cursor;
      let codePoints = 0;

      while (pos < maxEnd) {
        const cu = text.charCodeAt(pos);
        fp = ((fp << 1) + GEAR_TABLE[cu & 0xff]) >>> 0;
        if (isHighSurrogate(cu) && pos + 1 < maxEnd && isLowSurrogate(text.charCodeAt(pos + 1))) {
          const low = text.charCodeAt(pos + 1);
          fp = ((fp << 1) + GEAR_TABLE[low & 0xff]) >>> 0;
          pos += 2;
        } else {
          pos += 1;
        }
        codePoints += 1;

        if (codePoints >= minChars) {
          const mask = codePoints < targetChars ? MASK_STRICT : MASK_LOOSE;
          if ((fp & mask) === 0) {
            chosen = pos;
            break;
          }
        }
      }

      const rawCut = chosen ?? maxEnd;
      cut = snapCutPoint(text, cursor, rawCut, maxEnd, Math.min(minChars, Math.floor(maxChars * 0.5)));
      if (cut <= cursor) {
        cut = maxEnd;
      }
    }

    const slice = text.slice(cursor, cut);
    const trimmed = slice.trim();
    if (trimmed) {
      const leadingWs = slice.length - slice.trimStart().length;
      const charStart = cursor + leadingWs;
      const charEnd = charStart + trimmed.length;
      chunks.push({
        text: trimmed,
        contentKey: computeContentKey(trimmed),
        charStart,
        charEnd,
        tokenEst: Math.max(1, Math.ceil(trimmed.length / 4)),
        ordinal,
      });
      ordinal += 1;
    }

    cursor = cut;
  }

  return chunks;
}
