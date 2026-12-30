import { describe, expect, it } from 'vitest';
import {
  extractEpubDocument,
  extractHtmlDocument,
  extractMarkdownDocument,
  extractPlainTextDocument,
  htmlToMarkdown,
  stripGutenbergBoilerplate,
} from '../catalogues/document-extractors.ts';
import { readZipEntries } from '../catalogues/zip-reader.ts';

function buildStoredZip(files: Array<{ name: string; content: string }>): Uint8Array {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const dataBuf = Buffer.from(file.content, 'utf8');

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8); // STORED
    local.writeUInt32LE(0, 10);
    local.writeUInt32LE(0, 14); // crc32 ignored by reader
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, dataBuf);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt32LE(0, 12);
    cd.writeUInt32LE(0, 16);
    cd.writeUInt32LE(dataBuf.length, 20);
    cd.writeUInt32LE(dataBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    cdParts.push(cd, nameBuf);

    offset += local.length + nameBuf.length + dataBuf.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return new Uint8Array(Buffer.concat([...localParts, cdBuf, eocd]));
}

describe('document-extractors and zip-reader', () => {
  it('reads entries from a ZIP archive and extracts EPUB metadata + chapters', () => {
    const epub = buildStoredZip([
      { name: 'mimetype', content: 'application/epub+zip' },
      {
        name: 'META-INF/container.xml',
        content:
          '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf" /></rootfiles></container>',
      },
      {
        name: 'OEBPS/content.opf',
        content: `
          <package>
            <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
              <dc:title>Chronicles of the Talamasca</dc:title>
              <dc:creator>Archive Keeper</dc:creator>
              <dc:language>en</dc:language>
              <dc:subject>Occult History</dc:subject>
            </metadata>
            <manifest>
              <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml" />
              <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml" />
            </manifest>
            <spine>
              <itemref idref="ch1" />
              <itemref idref="ch2" />
            </spine>
          </package>
        `,
      },
      {
        name: 'OEBPS/ch1.xhtml',
        content: '<html><body><h1>Chapter One</h1><p>First <em>clue</em> &amp; note.</p></body></html>',
      },
      {
        name: 'OEBPS/ch2.xhtml',
        content: '<html><body><h2>Chapter Two</h2><p>Second entry in the vault.</p></body></html>',
      },
    ]);

    const entries = readZipEntries(epub);
    expect(entries.has('META-INF/container.xml')).toBe(true);

    const doc = extractEpubDocument(epub);
    expect(doc.title).toBe('Chronicles of the Talamasca');
    expect(doc.authors).toBe('Archive Keeper');
    expect(doc.language).toBe('en');
    expect(doc.tags).toEqual(['Occult History']);
    expect(doc.pages).toHaveLength(2);
    expect(doc.pages[0].markdown).toContain('# Chapter One');
    expect(doc.pages[0].markdown).toContain('*clue* & note.');
    expect(doc.pages[1].markdown).toContain('## Chapter Two');
  });

  it('parses Markdown frontmatter and splits sections', () => {
    const md = [
      '---',
      'title: "Field Notes on Entropy"',
      'author: Jane Doe',
      'tags: [physics, notes]',
      'lang: en',
      '---',
      '# Intro',
      'Opening remarks.',
      '',
      '## Derivation',
      'Second section details.',
    ].join('\n');

    const doc = extractMarkdownDocument(md, 'fallback');
    expect(doc.title).toBe('Field Notes on Entropy');
    expect(doc.authors).toBe('Jane Doe');
    expect(doc.tags).toEqual(['physics', 'notes']);
    expect(doc.language).toBe('en');
    expect(doc.pages.length).toBe(2);
  });

  it('strips Project Gutenberg boilerplate and extracts HTML', () => {
    const raw = [
      'Header junk',
      '*** START OF THE PROJECT GUTENBERG EBOOK TEST BOOK ***',
      'CHAPTER I',
      'It was a dark and stormy night.',
      '*** END OF THE PROJECT GUTENBERG EBOOK TEST BOOK ***',
      'Footer license junk',
    ].join('\n');

    expect(stripGutenbergBoilerplate(raw)).not.toContain('Header junk');
    expect(stripGutenbergBoilerplate(raw)).not.toContain('Footer license junk');
    const txtDoc = extractPlainTextDocument(raw, 'Test Book');
    expect(txtDoc.pages[0].markdown).toContain('## CHAPTER I');

    const html = '<html><head><title>Web Note</title><script>bad()</script></head><body><h1>Hello</h1><p>World</p></body></html>';
    expect(htmlToMarkdown(html)).not.toContain('bad()');
    const htmlDoc = extractHtmlDocument(html, 'fallback');
    expect(htmlDoc.title).toBe('Web Note');
    expect(htmlDoc.pages[0].markdown).toContain('# Hello');
  });

  it('handles out-of-range entities, multiline YAML tags, EOF frontmatter, and corrupt ZIPs', () => {
    expect(htmlToMarkdown('<p>Valid &#65; bad &#99999999; hex &#x110000;</p>')).toContain('Valid A bad');

    const mdMultiline = [
      '---',
      'title: Multiline Note',
      'tags:',
      '  - quantum',
      '  - archive',
      '---',
      'Body text here.',
    ].join('\n');
    const parsedMulti = extractMarkdownDocument(mdMultiline, 'fallback');
    expect(parsedMulti.title).toBe('Multiline Note');
    expect(parsedMulti.tags).toEqual(['quantum', 'archive']);

    const mdEof = '---\ntitle: Empty Body\ntags: [eof]\n---';
    const parsedEof = extractMarkdownDocument(mdEof, 'fallback');
    expect(parsedEof.title).toBe('Empty Body');
    expect(parsedEof.tags).toEqual(['eof']);

    // Windows backslash entry name normalization
    const winZip = buildStoredZip([{ name: 'META-INF\\container.xml', content: '<c/>' }]);
    expect(readZipEntries(winZip).has('META-INF/container.xml')).toBe(true);

    // Corrupt EOCD rejected
    expect(() => readZipEntries(new Uint8Array([1, 2, 3, 4]))).toThrow(/EOCD|End-of-Central-Directory/i);

    // ZIP64 entry count rejected
    const zip64 = Buffer.alloc(22);
    zip64.writeUInt32LE(0x06054b50, 0);
    zip64.writeUInt16LE(0xffff, 10);
    expect(() => readZipEntries(new Uint8Array(zip64))).toThrow(/ZIP64/i);
  });
});
