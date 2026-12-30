import { describe, expect, it } from 'vitest';
import {
  chunkPageText,
  computeContentKey,
  formatPageTextAsMarkdown,
  normalizePageText,
  toCanonicalId,
} from '../chunker.ts';

describe('chunker', () => {
  it('formats canonical IDs and normalizes text consistently', () => {
    expect(toCanonicalId('arxiv', '0704.0001')).toBe('arxiv:0704.0001');
    expect(normalizePageText('Line 1   \r\n\r\n\r\n\r\nLine 2\t')).toBe(
      'Line 1\n\nLine 2',
    );
  });

  it('produces deterministic FastCDC chunks with identical keys for unchanged text', () => {
    const paragraphA =
      'Quantum chromodynamics describes the strong interaction between quarks and gluons. '.repeat(
        18,
      );
    const paragraphB =
      'Perturbative resummation improves cross section predictions near threshold. '.repeat(
        18,
      );
    const doc = `${paragraphA}\n\n${paragraphB}`;

    const run1 = chunkPageText(doc, { minChars: 400, targetChars: 900, maxChars: 1400 });
    const run2 = chunkPageText(doc, { minChars: 400, targetChars: 900, maxChars: 1400 });

    expect(run1.length).toBeGreaterThanOrEqual(2);
    expect(run1).toEqual(run2);
    const normalizedDoc = normalizePageText(doc);
    for (const chunk of run1) {
      expect(chunk.contentKey).toBe(computeContentKey(chunk.text));
      expect(chunk.tokenEst).toBeGreaterThan(0);
      expect(chunk.charEnd).toBeGreaterThan(chunk.charStart);
      expect(normalizedDoc.slice(chunk.charStart, chunk.charEnd)).toBe(chunk.text);
    }

    // Identical first chunk survives an edit to the trailing paragraph
    const edited = `${paragraphA}\n\nCompletely revised closing analysis for version two.`.repeat(1);
    const runEdited = chunkPageText(edited, { minChars: 400, targetChars: 900, maxChars: 1400 });
    expect(runEdited[0].contentKey).toBe(run1[0].contentKey);
  });

  it('never splits UTF-16 surrogate pairs in multi-byte Unicode text', () => {
    const emojiBlock = '⚛️ Particle physics αβγ 🔬 '.repeat(120);
    const chunks = chunkPageText(emojiBlock, {
      minChars: 200,
      targetChars: 400,
      maxChars: 650,
    });
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      const first = chunk.text.charCodeAt(0);
      const last = chunk.text.charCodeAt(chunk.text.length - 1);
      // Must not start with a lone low surrogate or end with a lone high surrogate
      expect(first >= 0xdc00 && first <= 0xdfff).toBe(false);
      expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
    }
  });

  it('formats extracted PDF text into readable Markdown with headings, lists, and dehyphenation', () => {
    const raw = [
      'Abstract',
      'This study explores threshold resumma-',
      'tion effects in diphoton production.',
      '',
      '1 Introduction',
      '• First observation',
      '• Second observation',
      '',
      'The cross section is given by $d\\sigma/dM$.',
    ].join('\n');

    const md = formatPageTextAsMarkdown(raw);
    expect(md).toContain('### Abstract');
    expect(md).toContain('resummation effects');
    expect(md).toContain('### 1 Introduction');
    expect(md).toContain('- First observation\n- Second observation');
    expect(md).toContain('$d\\sigma/dM$');
  });

  it('returns empty array for blank input', () => {
    expect(chunkPageText('   \n\n  ')).toEqual([]);
  });
});
