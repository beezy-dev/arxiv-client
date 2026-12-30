import path from 'node:path';
import { normalizePageText } from '../chunker.ts';
import { readZipEntries } from './zip-reader.ts';

export interface ExtractedSection {
  pageNum: number;
  title: string;
  markdown: string;
  text: string;
  charCount: number;
}

export interface ExtractedDocument {
  title: string;
  authors: string;
  language?: string;
  tags: string[];
  date?: string;
  pages: ExtractedSection[];
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&hellip;/gi, '…')
    .replace(/&rsquo;|&lsquo;/gi, "'")
    .replace(/&rdquo;|&ldquo;/gi, '"')
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    });
}

export function htmlToMarkdown(html: string): string {
  if (!html) return '';
  let text = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<head[\s\S]*?<\/head>/gi, '')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  text = text
    .replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_m, code) => {
      const clean = decodeHtmlEntities(code.replace(/<[^>]+>/g, '')).trim();
      return `\n\n\`\`\`\n${clean}\n\`\`\`\n\n`;
    })
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, (_m, h) => `\n\n# ${h.replace(/<[^>]+>/g, '').trim()}\n\n`)
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, (_m, h) => `\n\n## ${h.replace(/<[^>]+>/g, '').trim()}\n\n`)
    .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, (_m, h) => `\n\n### ${h.replace(/<[^>]+>/g, '').trim()}\n\n`)
    .replace(/<h4[^>]*>([\s\S]*?)<\/h4>/gi, (_m, h) => `\n\n#### ${h.replace(/<[^>]+>/g, '').trim()}\n\n`)
    .replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, b) => {
      const inner = b.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      return inner ? `\n\n> ${inner}\n\n` : '\n\n';
    })
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_m, item) => {
      const inner = item.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      return inner ? `\n- ${inner}` : '';
    })
    .replace(/<(?:strong|b)[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, '**$1**')
    .replace(/<(?:em|i)[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, '*$1*')
    .replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, '`$1`')
    .replace(/<hr[^>]*\/?>/gi, '\n\n---\n\n')
    .replace(/<br[^>]*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|section|article|tr)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');

  text = decodeHtmlEntities(text);
  return normalizePageText(text);
}

function splitLongMarkdownIntoSections(
  markdown: string,
  fallbackTitle: string,
  maxChars = 6000,
): ExtractedSection[] {
  const normalized = normalizePageText(markdown);
  if (!normalized) {
    return [
      {
        pageNum: 1,
        title: fallbackTitle,
        markdown: '',
        text: '',
        charCount: 0,
      },
    ];
  }

  const paragraphs = normalized.split(/\n{2,}/);
  const sections: ExtractedSection[] = [];
  let buf: string[] = [];
  let bufLen = 0;

  const flush = () => {
    if (buf.length === 0) return;
    const md = buf.join('\n\n').trim();
    if (!md) {
      buf = [];
      bufLen = 0;
      return;
    }
    const headingMatch = /^#{1,3}\s+(.+)$/m.exec(md);
    sections.push({
      pageNum: sections.length + 1,
      title: headingMatch ? headingMatch[1].trim() : `Section ${sections.length + 1}`,
      markdown: md,
      text: md,
      charCount: md.replace(/\s+/g, '').length,
    });
    buf = [];
    bufLen = 0;
  };

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;
    const isMajorHeading = /^#{1,2}\s+/.test(trimmed);
    if ((isMajorHeading && buf.length > 0) || (bufLen + trimmed.length > maxChars && buf.length > 0)) {
      flush();
    }
    buf.push(trimmed);
    bufLen += trimmed.length + 2;
  }
  flush();

  return sections.length > 0
    ? sections
    : [
        {
          pageNum: 1,
          title: fallbackTitle,
          markdown: normalized,
          text: normalized,
          charCount: normalized.replace(/\s+/g, '').length,
        },
      ];
}

function extractXmlTagText(xml: string, tagName: string): string[] {
  const re = new RegExp(`<(?:[a-z0-9_-]+:)?${tagName}[^>]*>([\\s\\S]*?)<\\/(?:[a-z0-9_-]+:)?${tagName}>`, 'gi');
  const results: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const clean = decodeHtmlEntities(m[1].replace(/<[^>]+>/g, '')).trim();
    if (clean) results.push(clean);
  }
  return results;
}

function getAttr(tag: string, attr: string): string | null {
  const re = new RegExp(`\\b${attr}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = re.exec(tag);
  return m ? decodeHtmlEntities(m[1] ?? m[2] ?? '') : null;
}

export function extractEpubDocument(buffer: Uint8Array): ExtractedDocument {
  const entries = readZipEntries(buffer);
  const decoder = new TextDecoder('utf-8');

  const containerBytes = entries.get('META-INF/container.xml');
  if (!containerBytes) {
    throw new Error('Invalid EPUB: missing META-INF/container.xml.');
  }
  const containerXml = decoder.decode(containerBytes);
  const rootfileMatch = /<rootfile\b[^>]*>/i.exec(containerXml);
  const opfPath = rootfileMatch ? getAttr(rootfileMatch[0], 'full-path') : null;
  if (!opfPath) {
    throw new Error('Invalid EPUB: missing OPF rootfile path.');
  }

  const opfBytes = entries.get(opfPath);
  if (!opfBytes) {
    throw new Error(`Invalid EPUB: OPF file '${opfPath}' not found.`);
  }
  const opfXml = decoder.decode(opfBytes);
  const opfDir = path.posix.dirname(opfPath);

  const title = extractXmlTagText(opfXml, 'title')[0] ?? 'Untitled EPUB';
  const authors = extractXmlTagText(opfXml, 'creator').join(', ') || 'Unknown';
  const language = extractXmlTagText(opfXml, 'language')[0];
  const tags = extractXmlTagText(opfXml, 'subject');
  const date = extractXmlTagText(opfXml, 'date')[0];

  const manifest = new Map<string, { href: string; mediaType: string }>();
  const itemRe = /<item\b[^>]*>/gi;
  let itemMatch: RegExpExecArray | null;
  while ((itemMatch = itemRe.exec(opfXml)) !== null) {
    const tag = itemMatch[0];
    const id = getAttr(tag, 'id');
    const href = getAttr(tag, 'href');
    const mediaType = getAttr(tag, 'media-type') ?? '';
    if (id && href) {
      manifest.set(id, { href, mediaType });
    }
  }

  const spineIds: string[] = [];
  const itemrefRe = /<itemref\b[^>]*>/gi;
  let refMatch: RegExpExecArray | null;
  while ((refMatch = itemrefRe.exec(opfXml)) !== null) {
    const idref = getAttr(refMatch[0], 'idref');
    if (idref) spineIds.push(idref);
  }

  const pages: ExtractedSection[] = [];
  for (const idref of spineIds) {
    const item = manifest.get(idref);
    if (!item) continue;
    if (item.mediaType && !/html|xml/i.test(item.mediaType)) continue;
    const resolved = opfDir === '.' ? item.href : path.posix.normalize(path.posix.join(opfDir, item.href));
    let decodedResolved = resolved;
    try {
      decodedResolved = decodeURIComponent(resolved);
    } catch {
      decodedResolved = resolved;
    }
    const bytes = entries.get(resolved) ?? entries.get(decodedResolved);
    if (!bytes) continue;

    const xhtml = decoder.decode(bytes);
    const md = htmlToMarkdown(xhtml);
    if (!md) continue;

    const headingMatch = /^#{1,3}\s+(.+)$/m.exec(md);
    const titleTagMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(xhtml);
    const sectionTitle =
      headingMatch?.[1]?.trim() ||
      (titleTagMatch ? decodeHtmlEntities(titleTagMatch[1]).trim() : '') ||
      `Chapter ${pages.length + 1}`;

    pages.push({
      pageNum: pages.length + 1,
      title: sectionTitle,
      markdown: md,
      text: md,
      charCount: md.replace(/\s+/g, '').length,
    });
  }

  if (pages.length === 0) {
    pages.push({
      pageNum: 1,
      title,
      markdown: '',
      text: '',
      charCount: 0,
    });
  }

  return { title, authors, language, tags, date, pages };
}

function parseFrontmatter(raw: string): {
  meta: Record<string, string>;
  tags: string[];
  body: string;
} {
  const normalized = raw.replace(/\r\n?/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { meta: {}, tags: [], body: normalized };
  }
  let endIdx = normalized.indexOf('\n---\n', 4);
  let bodyStart = endIdx === -1 ? -1 : endIdx + 5;
  if (endIdx === -1 && normalized.endsWith('\n---')) {
    endIdx = normalized.length - 4;
    bodyStart = normalized.length;
  } else if (endIdx === -1 && normalized.trimEnd().endsWith('\n---')) {
    const trimmedLen = normalized.trimEnd().length;
    endIdx = trimmedLen - 4;
    bodyStart = trimmedLen;
  }
  if (endIdx === -1) {
    return { meta: {}, tags: [], body: normalized };
  }
  const header = normalized.slice(4, endIdx);
  const body = normalized.slice(bodyStart);
  const meta: Record<string, string> = {};
  let tags: string[] = [];
  let inTagsList = false;

  for (const rawLine of header.split('\n')) {
    const trimmed = rawLine.trim();
    if (inTagsList) {
      const listMatch = /^-\s+(.*)$/.exec(trimmed);
      if (listMatch) {
        const tagVal = listMatch[1].trim().replace(/^['"]|['"]$/g, '');
        if (tagVal) tags.push(tagVal);
        continue;
      }
      if (trimmed) {
        inTagsList = false;
      } else {
        continue;
      }
    }
    const m = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(trimmed);
    if (!m) continue;
    const key = m[1].toLowerCase();
    let val = m[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key === 'tags') {
      if (!val) {
        inTagsList = true;
      } else {
        const cleaned = val.replace(/^\[|\]$/g, '');
        tags = cleaned
          .split(',')
          .map((t) => t.trim().replace(/^['"]|['"]$/g, ''))
          .filter(Boolean);
      }
    } else {
      meta[key] = val;
    }
  }

  return { meta, tags, body };
}

export function extractMarkdownDocument(
  raw: string,
  fallbackTitle: string,
): ExtractedDocument {
  const { meta, tags, body } = parseFrontmatter(raw);
  const headingMatch = /^#\s+(.+)$/m.exec(body);
  const title = meta.title || headingMatch?.[1]?.trim() || fallbackTitle;
  const authors = meta.author || meta.authors || 'Personal';
  const language = meta.lang || meta.language;
  const date = meta.date;
  const pages = splitLongMarkdownIntoSections(body, title, 6000);
  return { title, authors, language, tags, date, pages };
}

export function stripGutenbergBoilerplate(raw: string): string {
  let text = raw.replace(/\r\n?/g, '\n');
  const startMatch = /\*\*\*\s*START OF (?:THE|THIS) PROJECT GUTENBERG EBOOK[^\n]*\*\*\*/i.exec(text);
  if (startMatch) {
    text = text.slice(startMatch.index + startMatch[0].length);
  }
  const endMatch = /\*\*\*\s*END OF (?:THE|THIS) PROJECT GUTENBERG EBOOK[^\n]*\*\*\*/i.exec(text);
  if (endMatch) {
    text = text.slice(0, endMatch.index);
  }
  return text.trim();
}

export function extractPlainTextDocument(
  raw: string,
  fallbackTitle: string,
): ExtractedDocument {
  const body = stripGutenbergBoilerplate(raw);
  // Promote obvious chapter markers to Markdown headings so section splitting works naturally
  const withHeadings = body.replace(
    /^(CHAPTER|PART|BOOK)\s+([IVXLCDM0-9]+[^\n]{0,60})$/gm,
    '## $1 $2',
  );
  const pages = splitLongMarkdownIntoSections(withHeadings, fallbackTitle, 6000);
  return {
    title: fallbackTitle,
    authors: 'Unknown',
    tags: [],
    pages,
  };
}

export function extractHtmlDocument(
  raw: string,
  fallbackTitle: string,
): ExtractedDocument {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1]).trim() || fallbackTitle : fallbackTitle;
  const md = htmlToMarkdown(raw);
  const pages = splitLongMarkdownIntoSections(md, title, 6000);
  return {
    title,
    authors: 'Unknown',
    tags: [],
    pages,
  };
}
