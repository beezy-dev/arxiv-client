import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ArxivPaper } from '../../server/types.ts';

vi.mock('@/components/PdfReader', () => ({
  PdfReader: ({ paper }: { paper: ArxivPaper }) => (
    <div data-testid="mock-pdf-reader">PDF Reader for {paper.id}</div>
  ),
}));

import { PaperDetailDialog } from '@/components/PaperDetailDialog';

const PAPER: ArxivPaper = {
  id: '0704.0001',
  submitter: 'Pavel Nadolsky',
  authors: 'C. Balázs, E. L. Berger',
  title: 'Diphoton Cross Sections',
  comments: '37 pages, 15 figures',
  'journal-ref': 'Phys.Rev.D76:013009,2007',
  doi: '10.1103/PhysRevD.76.013009',
  'report-no': 'ANL-HEP-PR-07-12',
  categories: 'hep-ph',
  license: 'http://arxiv.org/licenses/nonexclusive-distrib/1.0/',
  abstract: 'Perturbative QCD analysis.',
  versions: [
    { version: 'v1', created: 'Mon, 2 Apr 2007 19:18:42 GMT' },
    { version: 'v2', created: 'Tue, 24 Jul 2007 20:10:27 GMT' },
  ],
  update_date: '2008-11-26',
  authors_parsed: [
    ['Balázs', 'C.', ''],
    ['Berger', 'E. L.', ''],
  ],
};

describe('PaperDetailDialog', () => {
  it('renders full metadata, version history, gsutil command, and embedded PDF reader with layout toggles', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <PaperDetailDialog
        paper={PAPER}
        initialLayout="split"
        isSelected={false}
        onToggleSelect={vi.fn()}
        onSelectCategory={vi.fn()}
        onClose={onClose}
        onNotify={vi.fn()}
      />,
    );

    expect(screen.getByText('Pavel Nadolsky')).toBeInTheDocument();
    expect(screen.getByText('37 pages, 15 figures')).toBeInTheDocument();
    expect(screen.getByText('Phys.Rev.D76:013009,2007')).toBeInTheDocument();
    expect(screen.getByText('ANL-HEP-PR-07-12')).toBeInTheDocument();
    expect(screen.getByText('v1')).toBeInTheDocument();
    expect(screen.getByText('v2')).toBeInTheDocument();
    expect(
      screen.getByText(
        /gsutil cp gs:\/\/arxiv-dataset\/arxiv\/arxiv\/pdf\/0704\/0704\.0001v2\.pdf/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByTestId('mock-pdf-reader')).toBeInTheDocument();

    // Switch to Metadata-only hides PDF reader
    await user.click(screen.getByRole('button', { name: 'Metadata' }));
    expect(screen.queryByTestId('mock-pdf-reader')).not.toBeInTheDocument();

    // Switch to PDF-only shows PDF reader and hides bibliographic section
    await user.click(screen.getByRole('button', { name: 'PDF' }));
    expect(screen.getByTestId('mock-pdf-reader')).toBeInTheDocument();
    expect(screen.queryByText('Pavel Nadolsky')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Close paper details/i }));
    expect(onClose).toHaveBeenCalled();
  });
});
