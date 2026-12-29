import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArxivPaper } from '../../server/types.ts';
import { BulkAccessPanel } from '@/components/BulkAccessPanel';

const SELECTED: ArxivPaper[] = [
  {
    id: '2003.00001',
    submitter: null,
    authors: 'Alice Smith',
    title: 'Sample March 2020 Paper',
    comments: null,
    'journal-ref': null,
    doi: null,
    'report-no': null,
    categories: 'cs.LG',
    license: null,
    abstract: 'Abstract',
    versions: [{ version: 'v1', created: 'Sun, 1 Mar 2020 12:00:00 GMT' }],
    update_date: '2020-03-02',
  },
];

describe('BulkAccessPanel', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('renders presets, selected queue script, and updates custom gsutil command', async () => {
    const user = userEvent.setup();
    render(
      <BulkAccessPanel
        selectedPapers={SELECTED}
        onRemovePaper={vi.fn()}
        onClearSelection={vi.fn()}
        onNotify={vi.fn()}
      />,
    );

    expect(
      screen.getByText(/gsutil ls gs:\/\/arxiv-dataset\/arxiv\//),
    ).toBeInTheDocument();
    expect(
      screen.getAllByText(
        /gs:\/\/arxiv-dataset\/arxiv\/arxiv\/pdf\/2003\/2003\.00001v1\.pdf/,
      ).length,
    ).toBeGreaterThanOrEqual(2);

    const yymmInput = screen.getByLabelText(/Month folder/i);
    await user.clear(yymmInput);
    await user.type(yymmInput, '2105');

    expect(
      screen.getByText(
        /gsutil -m cp -r gs:\/\/arxiv-dataset\/arxiv\/arxiv\/pdf\/2105\//,
      ),
    ).toBeInTheDocument();
  });

  it('loads and displays live GCS JSON API folders and objects', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          prefixes: ['arxiv/arxiv/', 'arxiv/gr-qc/'],
          items: [
            {
              name: 'arxiv/README.txt',
              size: '2048',
              updated: '2024-01-01T00:00:00Z',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    const user = userEvent.setup();
    render(
      <BulkAccessPanel
        selectedPapers={[]}
        onRemovePaper={vi.fn()}
        onClearSelection={vi.fn()}
        onNotify={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: /Load arxiv\//i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'arxiv/' })).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'gr-qc/' })).toBeInTheDocument();
    expect(screen.getByText('README.txt')).toBeInTheDocument();
    expect(screen.getByText('2.00 KB')).toBeInTheDocument();
  });
});
