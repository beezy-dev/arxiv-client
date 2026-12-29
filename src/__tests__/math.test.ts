import { describe, expect, it } from 'vitest';
import { parseMathSegments, renderLatexToHtml } from '@/lib/math';

describe('math helper', () => {
  it('parses inline, display, and escaped dollar signs', () => {
    const segments = parseMathSegments(
      'We study $(k,\\ell)$-graphs and $$E = mc^2$$ costing \\$5.',
    );
    expect(segments).toEqual([
      { type: 'text', value: 'We study ' },
      { type: 'inline-math', value: '(k,\\ell)' },
      { type: 'text', value: '-graphs and ' },
      { type: 'display-math', value: 'E = mc^2' },
      { type: 'text', value: ' costing $5.' },
    ]);
  });

  it('renders valid TeX and gracefully handles malformed TeX without throwing', () => {
    const html = renderLatexToHtml('E = mc^2', false);
    expect(html).toContain('katex');

    const bad = renderLatexToHtml('\\nonexistentcommand{', false);
    expect(typeof bad).toBe('string');
  });
});
