import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ArxivSetupCard } from '@/components/ArxivSetupCard';
import { ARXIV_KAGGLE_DATASET_URL } from '../../server/types.ts';

const settingsResponse = {
  metadataPath: '/data/arxiv-metadata-oai-snapshot.json',
  exists: true,
  fileSizeBytes: 10,
  cacheDir: '/c',
  localPdfDir: '/c/pdfs',
  dbPath: '/c/db.sqlite',
  kaggleUrl: ARXIV_KAGGLE_DATASET_URL,
  indexStatus: {
    mode: 'indexing',
    indexedCount: 0,
    estimatedTotal: null,
    progressPercent: 0,
    fileSizeBytes: 10,
    filePath: 'arxiv-metadata-oai-snapshot.json',
    error: null,
  },
};

describe('ArxivSetupCard', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('validates the path live, shows a first-record preview, and saves', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/settings/arxiv/validate') {
        return new Response(
          JSON.stringify({
            path: '/data/arxiv-metadata-oai-snapshot.json',
            valid: true,
            exists: true,
            sizeBytes: 1048576,
            reason: null,
            firstRecord: { id: '0704.0001', title: 'Calculation of prompt diphoton production' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url === '/api/settings/arxiv' && init?.method === 'POST') {
        return new Response(JSON.stringify(settingsResponse), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });
    const onSaved = vi.fn();
    const user = userEvent.setup();
    render(<ArxivSetupCard onSaved={onSaved} onNotify={vi.fn()} />);

    expect(screen.getByRole('link', { name: ARXIV_KAGGLE_DATASET_URL })).toHaveAttribute(
      'href',
      ARXIV_KAGGLE_DATASET_URL,
    );
    const saveBtn = screen.getByRole('button', { name: /Save & Index/i });
    expect(saveBtn).toBeDisabled();

    await user.type(
      screen.getByLabelText('Snapshot file path'),
      '/data/arxiv-metadata-oai-snapshot.json',
    );
    await waitFor(() => {
      expect(screen.getByText(/Valid snapshot/)).toBeInTheDocument();
    });
    expect(screen.getByText(/0704\.0001/)).toBeInTheDocument();

    await user.click(saveBtn);
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/settings/arxiv',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('blocks saving when validation reports an invalid file', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(
        JSON.stringify({
          path: '/nope.json',
          valid: false,
          exists: false,
          sizeBytes: 0,
          reason: 'File not found.',
          firstRecord: null,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const user = userEvent.setup();
    render(<ArxivSetupCard onSaved={vi.fn()} onNotify={vi.fn()} />);

    await user.type(screen.getByLabelText('Snapshot file path'), '/nope.json');
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('File not found.');
    });
    expect(screen.getByRole('button', { name: /Save & Index/i })).toBeDisabled();
  });
});
