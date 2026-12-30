import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MarkdownView } from '@/components/MarkdownView';

describe('MarkdownView', () => {
  it('renders headings, paragraphs, lists, code, bold/italic, KaTeX math, and term highlights safely', () => {
    const md = [
      '## Results',
      '',
      'We measure **prompt diphoton** *cross sections* with `alpha_s` and $E=mc^2$.',
      '',
      '- First item',
      '- Second item',
      '',
      '```txt',
      'raw code block',
      '```',
    ].join('\n');

    const { container } = render(
      <MarkdownView markdown={md} highlightTerms={['diphoton']} />,
    );

    expect(screen.getByRole('heading', { level: 2, name: 'Results' })).toBeInTheDocument();
    expect(screen.getByText('alpha_s')).toBeInTheDocument();
    expect(screen.getByText('First item')).toBeInTheDocument();
    expect(screen.getByText('Second item')).toBeInTheDocument();
    expect(screen.getByText('raw code block')).toBeInTheDocument();
    expect(container.querySelector('.katex')).toBeInTheDocument();

    const marks = container.querySelectorAll('mark');
    expect(marks.length).toBeGreaterThanOrEqual(1);
    expect(marks[0]).toHaveTextContent(/diphoton/i);
  });
});
