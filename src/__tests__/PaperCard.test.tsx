import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ArxivPaper } from '../../server/types.ts';
import { PaperCard } from '@/components/PaperCard';

const PAPER: ArxivPaper = {
  id: '0704.0001',
  submitter: 'Pavel Nadolsky',
  authors: 'C. Balázs, E. L. Berger, P. M. Nadolsky',
  title: 'Calculation of prompt diphoton production cross sections',
  comments: '37 pages, 15 figures',
  'journal-ref': 'Phys.Rev.D76:013009,2007',
  doi: '10.1103/PhysRevD.76.013009',
  'report-no': 'ANL-HEP-PR-07-12',
  categories: 'hep-ph hep-ex',
  license: null,
  abstract: 'A fully differential calculation in perturbative QCD.',
  versions: [
    { version: 'v1', created: 'Mon, 2 Apr 2007 19:18:42 GMT' },
    { version: 'v2', created: 'Tue, 24 Jul 2007 20:10:27 GMT' },
  ],
  update_date: '2008-11-26',
};

describe('PaperCard', () => {
  it('renders metadata, external arXiv/DOI links, and fires callbacks', async () => {
    const user = userEvent.setup();
    const onToggleSelect = vi.fn();
    const onInspect = vi.fn();
    const onSelectCategory = vi.fn();

    render(
      <PaperCard
        paper={PAPER}
        isSelected={false}
        onToggleSelect={onToggleSelect}
        onInspect={onInspect}
        onSelectCategory={onSelectCategory}
      />,
    );

    expect(screen.getByText(/prompt diphoton production/i)).toBeInTheDocument();
    expect(screen.getByText(/C. Balázs/)).toBeInTheDocument();

    expect(
      screen.getByRole('link', { name: /Open arXiv abstract page for 0704.0001/i }),
    ).toHaveAttribute('href', 'https://arxiv.org/abs/0704.0001');
    expect(
      screen.getByRole('link', { name: /Open arXiv PDF for 0704.0001/i }),
    ).toHaveAttribute('href', 'https://arxiv.org/pdf/0704.0001');
    expect(
      screen.getByRole('link', { name: /Open DOI link for 0704.0001/i }),
    ).toHaveAttribute('href', 'https://doi.org/10.1103/PhysRevD.76.013009');

    await user.click(screen.getByRole('checkbox', { name: /Select 0704.0001/i }));
    expect(onToggleSelect).toHaveBeenCalledWith(PAPER);

    await user.click(screen.getByRole('button', { name: /Filter by category hep-ph/i }));
    expect(onSelectCategory).toHaveBeenCalledWith('hep-ph');

    await user.click(screen.getByRole('button', { name: /Open embedded PDF reader for 0704.0001/i }));
    expect(onInspect).toHaveBeenCalledWith(PAPER, 'pdf');
  });

  it('renders clickable matched PDF passages and fires onInspectPassage', async () => {
    const user = userEvent.setup();
    const onInspectPassage = vi.fn();
    const passage = {
      catalogueId: 'arxiv',
      itemId: PAPER.id,
      canonicalId: `arxiv:${PAPER.id}`,
      paperId: PAPER.id,
      version: 'v2',
      pageNum: 7,
      ordinal: 1,
      charStart: 0,
      charEnd: 40,
      snippet: 'We analyze threshold resummation effects here.',
      text: 'We analyze threshold resummation effects here.',
      score: -1.5,
      matchedTerms: ['resummation'],
    };

    render(
      <PaperCard
        paper={PAPER}
        isSelected={false}
        passages={[passage]}
        onToggleSelect={vi.fn()}
        onInspect={vi.fn()}
        onInspectPassage={onInspectPassage}
        onSelectCategory={vi.fn()}
      />,
    );

    expect(screen.getByText('Matched PDF Passages')).toBeInTheDocument();
    const jumpBtn = screen.getByRole('button', { name: 'Jump to page 7 of 0704.0001' });
    await user.click(jumpBtn);
    expect(onInspectPassage).toHaveBeenCalledWith(PAPER, passage);
  });
});
