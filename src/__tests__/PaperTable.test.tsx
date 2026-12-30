import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ArxivPaper } from '../../server/types.ts';
import { PaperTable } from '@/components/PaperTable';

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

describe('PaperTable', () => {
  it('renders a single burger menu trigger per row instead of inline action buttons', () => {
    render(
      <PaperTable
        papers={[PAPER]}
        selectedIds={new Set()}
        onToggleSelect={vi.fn()}
        onInspect={vi.fn()}
        onSelectCategory={vi.fn()}
      />,
    );

    expect(
      screen.getByRole('button', { name: 'Actions for 0704.0001' }),
    ).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Details' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Read' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'PDF' })).not.toBeInTheDocument();
  });

  it('opens the action menu, executes commands, and exposes external links', async () => {
    const user = userEvent.setup();
    const onInspect = vi.fn();
    const onToggleSelect = vi.fn();

    render(
      <PaperTable
        papers={[PAPER]}
        selectedIds={new Set()}
        onToggleSelect={onToggleSelect}
        onInspect={onInspect}
        onSelectCategory={vi.fn()}
      />,
    );

    const trigger = screen.getByRole('button', { name: 'Actions for 0704.0001' });
    await user.click(trigger);

    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menuitem', { name: 'Open arXiv abstract' })).toHaveAttribute(
      'href',
      'https://arxiv.org/abs/0704.0001',
    );
    expect(screen.getByRole('menuitem', { name: 'Open arXiv PDF' })).toHaveAttribute(
      'href',
      'https://arxiv.org/pdf/0704.0001',
    );
    expect(screen.getByRole('menuitem', { name: 'Open DOI' })).toHaveAttribute(
      'href',
      'https://doi.org/10.1103/PhysRevD.76.013009',
    );

    await user.click(screen.getByRole('menuitem', { name: 'Inspect details' }));
    expect(onInspect).toHaveBeenCalledWith(PAPER, 'split');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    await user.click(trigger);
    await user.click(screen.getByRole('menuitem', { name: 'Read PDF' }));
    expect(onInspect).toHaveBeenCalledWith(PAPER, 'pdf');

    await user.click(trigger);
    await user.click(screen.getByRole('menuitem', { name: 'Add to bulk queue' }));
    expect(onToggleSelect).toHaveBeenCalledWith(PAPER);
  });

  it('supports keyboard navigation with ArrowDown, ArrowUp, End, Home, and Escape', async () => {
    const user = userEvent.setup();

    render(
      <PaperTable
        papers={[PAPER]}
        selectedIds={new Set([PAPER.id])}
        onToggleSelect={vi.fn()}
        onInspect={vi.fn()}
        onSelectCategory={vi.fn()}
      />,
    );

    const trigger = screen.getByRole('button', { name: 'Actions for 0704.0001' });
    trigger.focus();

    await user.keyboard('{ArrowDown}');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menuitem', { name: 'Inspect details' })).toHaveFocus();

    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Read PDF' })).toHaveFocus();

    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Remove from bulk queue' })).toHaveFocus();

    await user.keyboard('{End}');
    expect(screen.getByRole('menuitem', { name: 'Open DOI' })).toHaveFocus();

    await user.keyboard('{Home}');
    expect(screen.getByRole('menuitem', { name: 'Inspect details' })).toHaveFocus();

    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('menuitem', { name: 'Open DOI' })).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
  });

  it('renders matched PDF passage page-jump badge and fires onInspectPassage', async () => {
    const user = userEvent.setup();
    const onInspectPassage = vi.fn();
    const passage = {
      catalogueId: 'arxiv',
      itemId: PAPER.id,
      canonicalId: `arxiv:${PAPER.id}`,
      paperId: PAPER.id,
      version: 'v2',
      pageNum: 4,
      ordinal: 0,
      charStart: 0,
      charEnd: 32,
      snippet: 'Diphoton cross section at NLO.',
      text: 'Diphoton cross section at NLO.',
      score: -2.1,
      matchedTerms: ['Diphoton'],
    };

    render(
      <PaperTable
        papers={[PAPER]}
        selectedIds={new Set()}
        matchedPassages={{ [PAPER.id]: [passage] }}
        onToggleSelect={vi.fn()}
        onInspect={vi.fn()}
        onInspectPassage={onInspectPassage}
        onSelectCategory={vi.fn()}
      />,
    );

    const jumpBtn = screen.getByRole('button', { name: 'Jump to page 4 of 0704.0001' });
    await user.click(jumpBtn);
    expect(onInspectPassage).toHaveBeenCalledWith(PAPER, passage);
  });
});
